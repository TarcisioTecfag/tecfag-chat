import React, { useState, useEffect } from "react";
import { useTrainingSurface } from "@/hooks/useTrainingSurface";
import { sortAlphabeticallyByName } from "@/lib/operator-initial-navigation";
import { formatDateKeySaoPaulo } from "@/lib/crm/closed-at-policy";
import {
  classifyDealActivityAuthor,
  resolveDealEventAuthor,
  resolveStructuredNoteDisplayTitle,
} from "@/lib/crm/timeline-authorship";
import { formatBrtTimeAndDate } from "@/lib/chat-preview";
import {
  X,
  Building2,
  DollarSign,
  Star,
  User,
  Clock,
  CheckCircle2,
  XCircle,
  PauseCircle,
  MessageSquare,
  ListTodo,
  History,
  Phone,
  Mail,
  Send,
  Plus,
  ChevronRight,
  ExternalLink,
  Edit2,
  Check,
  AlertCircle,
  Loader2,
  Calendar,
  Bookmark,
  Trash2,
  MessageCircle,
  Package,
  FileText,
  Copy,
  Percent,
  ShoppingBag,
  Users,
  RotateCcw,
  Link2,
  Unlink,
  Paperclip,
  ClipboardCheck,
  Sparkles,
  Download,
  ArrowLeft,
  UploadCloud,
  FileUp,
  Eye,
  EyeOff,
  Pencil,
  CheckSquare,
  Utensils,
  MapPin,
  Pin,
  Bold,
  Italic,
  List,
  ListOrdered,
  PhoneCall,
  ChevronDown,
  ChevronUp,
  Search,
  ImageIcon,
  UserPlus,
  Lock,
  Megaphone,
  ShieldCheck,
  ArrowUpRight,
  Headset,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { DealDetailPageSkeleton } from "@/components/ui/SystemSkeletons";
import { toast } from "sonner";
import { DealAddContactDrawer, formatContactRoleLabel } from "./DealAddContactDrawer";
import { ContactPhoneTypeBadge } from "./ContactPhonesEditor";
import { DealLinkAccountDrawer } from "./DealLinkAccountDrawer";
import { SupervisorWhisperModal } from "../chat/SupervisorWhisperModal";
import { DealStatusBadge } from "./deal-status-config";
import { AudioWithSpeed } from "@/components/ui/audio-with-speed";
import { AppNavLink, useHorizontalActiveTabScroll } from "@/components/ui/AppNavLink";
import {
  buildChatRoutePath,
  buildDealRoutePath,
  readUrlSearchParam,
  useSyncSearchParamWithState,
} from "@/lib/app-routes";
import { useChat } from "@/hooks/useChatState";
import { AccountDetailModal } from "./AccountDetailModal";
import { CreateTaskModal, type EditingTaskData } from "./CreateTaskModal";
import { CustomFieldsEditor, CustomFieldsSummary, changedCustomFieldValues } from "./CustomFieldsEditor";
import { CrmDatePicker } from "./CrmDatePicker";
import { SystemDateTimePicker } from "@/components/ui/system-date-time-picker";
import { ContactCustomFieldsCard } from "./ContactCustomFieldsCard";
import { DealEmailTab } from "./DealEmailTab";
import { DealFreightQuoteTab } from "./DealFreightQuoteTab";
import { CatalogSelect } from "./CatalogSelect";
import { useRdMarketingJourney } from "@/hooks/useRdMarketingJourney";
import { RdMarketingJourneyControls, ContactDealsList } from "./RdMarketingJourneyControls";
import { SaleCelebrationModal, type SaleCelebrationData } from "./SaleCelebrationModal";
import { getAiPersona } from "@/lib/ai-persona";
import { formatVigosPhoneNumber, getVigosPhoneLink } from "@/lib/utils";
import type { JourneyEvent } from "@/lib/rd-marketing/journey-types";
import {
  DealFilePreviewModal,
  DealFileItem,
  getFileCategory,
  getCategoryBadge,
  formatBytes,
  downloadDealFileSafely,
  stripDownloadParamFromFileUrl,
} from "./DealFilePreviewModal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { SystemTooltip } from "@/components/ui/tooltip";
import {
  SERVICE_PRIORITY_OPTIONS,
  computeServiceSlaSnapshot,
  formatSlaCompactDuration,
  getServicePriorityMeta,
  isRetentionOutcome,
  normalizePipelineMode,
  normalizeServiceConfig,
  type ServicePriority,
} from "@/lib/crm/service-pipeline-policy";
import { formatDealEvent } from "@/lib/crm/deal-event-format";
import {
  filterAndGroupCatalogProducts,
  formatShortProductCategory,
  type CrmProductGroupFilter,
} from "@/lib/crm/product-grouping";
import {
  fetchDealDetailWithCache,
  fetchPipelinesCached,
  fetchTransferPipelinesCached,
  getCachedDealDetailSync,
  getCachedPipelinesSync,
  getCachedTransferPipelinesSync,
  getDealPreviewSync,
  invalidateDealCache,
} from "@/lib/crm/deal-prefetch";
import { HiddenStageTransferDialog } from "./HiddenStageTransferDialog";
import { DealOwnerTransferDialog } from "./DealOwnerTransferDialog";
import { DuplicateDealDialog } from "./DuplicateDealDialog";
import { DeleteDealDialog } from "./DeleteDealDialog";
import { hasCrmPermission, normalizeGroupPermissions } from "@/lib/rbac";
import {
  isManualTransferReasonRequired,
  type ManualTransferReasonCode,
} from "@/lib/crm/manual-transfer-reason";

export function normalizeMultilineMarkdown(rawText: string): string {
  if (!rawText) return "";
  let text = rawText.replace(/\r\n/g, "\n");

  // Converte tags HTML caso presentes
  text = text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div)>/gi, "\n")
    .replace(/<(p|div)(?:\s[^>]*)?>/gi, "")
    .replace(/<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi, "- $1\n")
    .replace(/<\/?(ul|ol)(?:\s[^>]*)?>/gi, "\n")
    .replace(/<img\s+[^>]*src=["']([^"']+)["'][^>]*>/gi, "![Imagem anexada]($1)")
    .replace(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
    .replace(/<(strong|b)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi, "**$2**")
    .replace(/<(em|i)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi, "*$2*")
    .replace(/&nbsp;/gi, " ");

  const wrapLinePreservingListPrefix = (line: string, marker: string) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    const listMatch = line.match(/^(\s*(?:[-*•]|\d+[.)])\s+)(.*)$/);
    if (listMatch) {
      const innerContent = listMatch[2].trim();
      return innerContent ? `${listMatch[1]}${marker}${innerContent}${marker}` : line;
    }
    return `${marker}${trimmed}${marker}`;
  };

  // Expande blocos ***negrito e itálico*** multilinha linha por linha
  text = text.replace(/\*\*\*([\s\S]+?)\*\*\*/g, (match, inner: string) => {
    if (!inner.includes("\n")) return match;
    return inner
      .split("\n")
      .map((line) => wrapLinePreservingListPrefix(line, "***"))
      .join("\n");
  });

  // Expande blocos **negrito** multilinha linha por linha
  text = text.replace(/\*\*([\s\S]+?)\*\*/g, (match, inner: string) => {
    if (!inner.includes("\n")) return match;
    return inner
      .split("\n")
      .map((line) => wrapLinePreservingListPrefix(line, "**"))
      .join("\n");
  });

  // Expande blocos *itálico* multilinha linha por linha
  text = text.replace(/(^|[^*])\*([^*][\s\S]*?[^*])\*(?!\*)/g, (match, prefix: string, inner: string) => {
    if (!inner.includes("\n")) return match;
    const expanded = inner
      .split("\n")
      .map((line) => wrapLinePreservingListPrefix(line, "*"))
      .join("\n");
    return `${prefix}${expanded}`;
  });

  return text;
}

function NoteInlineImage({ src, alt }: { src: string; alt?: string }) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    const fallbackName = (alt || "Imagem da anotação").trim();
    return (
      <div className="my-1.5 flex items-center gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-xs max-w-md">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-500/25 bg-amber-500/10 text-amber-500">
          <ImageIcon className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold text-foreground">{fallbackName}</p>
          <p className="text-[10px] text-muted-foreground leading-snug">
            Imagem enviada antes da persistência permanente — edite a anotação (lápis) para reenviá-la
          </p>
        </div>
      </div>
    );
  }

  return (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      className="my-1.5 inline-block max-w-full overflow-hidden rounded-lg border border-border bg-muted/20 hover:border-primary/50 transition-colors"
    >
      <img
        src={src}
        alt={alt || "Imagem da anotação"}
        onError={() => setFailed(true)}
        className="max-h-64 max-w-full object-contain rounded-lg block"
        loading="lazy"
      />
    </a>
  );
}

function NoteInlineAttachmentCard({
  href,
  displayFileName,
  displaySize,
}: {
  href: string;
  displayFileName: string;
  displaySize: string | null;
}) {
  const [isDownloading, setIsDownloading] = useState(false);
  const [mediaFailed, setMediaFailed] = useState(false);

  const cat = getFileCategory(displayFileName, "");
  const badge = getCategoryBadge(cat, displayFileName);
  const BadgeIcon = badge.icon;
  const inlineMediaUrl = stripDownloadParamFromFileUrl(href);

  const handleDownloadClick = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isDownloading) return;
    setIsDownloading(true);
    try {
      const ok = await downloadDealFileSafely(href, displayFileName);
      if (!ok) {
        setMediaFailed(true);
      }
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div className="my-1.5 max-w-md space-y-1.5">
      {cat === "video" && !mediaFailed && inlineMediaUrl && (
        <div className="overflow-hidden rounded-xl border border-border bg-black/90 shadow-2xs">
          <video
            controls
            playsInline
            preload="metadata"
            src={inlineMediaUrl}
            onError={() => setMediaFailed(true)}
            className="max-h-64 w-full object-contain block"
          />
        </div>
      )}

      {cat === "audio" && !mediaFailed && inlineMediaUrl && (
        <div className="rounded-xl border border-border bg-card p-2.5 shadow-2xs">
          <AudioWithSpeed src={inlineMediaUrl} className="w-full" audioClassName="h-8 flex-1 min-w-0" />
        </div>
      )}

      <button
        type="button"
        disabled={isDownloading}
        onClick={handleDownloadClick}
        className={`flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-xs shadow-2xs transition-colors max-w-sm group cursor-pointer ${
          mediaFailed
            ? "border-amber-500/25 bg-amber-500/[0.06] hover:bg-amber-500/10"
            : "border-border bg-card hover:border-primary/50 hover:bg-muted/30"
        }`}
      >
        <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${badge.color}`}>
          <BadgeIcon className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold text-foreground group-hover:text-primary transition-colors">
            {displayFileName}
          </p>
          <p className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wide">
            {badge.label}
            {displaySize ? ` • ${displaySize}` : ""}
            {mediaFailed ? " • REENVIAR NA NOTA" : ""}
          </p>
        </div>
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
          {isDownloading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
        </div>
      </button>
    </div>
  );
}

export function renderInlineMarkdown(text: string, depth = 0): React.ReactNode {
  if (!text) return "";
  if (depth > 4) return text;

  const tokenRegex = /(!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|\*\*\*.+?\*\*\*|\*\*.+?\*\*|\*[^*]+\*)/g;
  const parts = text.split(tokenRegex);

  return parts.map((part, index) => {
    if (!part) return null;

    const imgMatch = part.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const [, alt, url] = imgMatch;
      const cleanUrl = url.trim();
      const src =
        cleanUrl.startsWith("http://") ||
        cleanUrl.startsWith("https://") ||
        cleanUrl.startsWith("data:") ||
        cleanUrl.startsWith("blob:") ||
        cleanUrl.startsWith("/")
          ? cleanUrl
          : `https://${cleanUrl}`;
      return <NoteInlineImage key={index} src={src} alt={alt} />;
    }

    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const [, label, url] = linkMatch;
      const cleanUrl = url.trim();
      const href =
        cleanUrl.startsWith("http://") ||
        cleanUrl.startsWith("https://") ||
        cleanUrl.startsWith("mailto:") ||
        cleanUrl.startsWith("/")
          ? cleanUrl
          : `https://${cleanUrl}`;

      const isAttachmentLink =
        label.trim().startsWith("📎") || (cleanUrl.includes("/api/crm/deals/") && cleanUrl.includes("/files/"));
      if (isAttachmentLink) {
        const cleanLabel = label.replace(/^📎\s*/, "").trim();
        const sizeMatch = cleanLabel.match(/^(.*?)\s*\(([^)]+)\)$/);
        const displayFileName = sizeMatch ? sizeMatch[1].trim() : cleanLabel;
        const displaySize = sizeMatch ? sizeMatch[2].trim() : null;

        return (
          <NoteInlineAttachmentCard
            key={index}
            href={href}
            displayFileName={displayFileName}
            displaySize={displaySize}
          />
        );
      }

      return (
        <a
          key={index}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary font-semibold underline hover:opacity-80 transition-opacity break-all cursor-pointer"
        >
          {renderInlineMarkdown(label, depth + 1)}
        </a>
      );
    }

    if (part.startsWith("***") && part.endsWith("***") && part.length >= 6) {
      return (
        <strong key={index} className="font-extrabold italic text-foreground">
          {renderInlineMarkdown(part.slice(3, -3), depth + 1)}
        </strong>
      );
    }

    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return (
        <strong key={index} className="font-extrabold text-foreground">
          {renderInlineMarkdown(part.slice(2, -2), depth + 1)}
        </strong>
      );
    }

    if (part.startsWith("*") && part.endsWith("*") && part.length >= 2 && !part.startsWith("**")) {
      return (
        <em key={index} className="italic text-foreground/90">
          {renderInlineMarkdown(part.slice(1, -1), depth + 1)}
        </em>
      );
    }

    return part;
  });
}

export function renderCrmMediaOrTextContent(
  rawText?: string | null,
  options?: { compact?: boolean }
): React.ReactNode {
  if (!rawText) return null;
  const cleaned = String(rawText)
    .replace(/\(sent\)/gi, "(enviada)")
    .replace(/\(delivered\)/gi, "(entregue)")
    .replace(/\(read\)/gi, "(lida)")
    .replace(/\(received\)/gi, "(recebida)");

  // Detecta [MEDIA:image|video|audio|document|sticker]<id>(:<extra>)? em qualquer posição da string
  const mediaMatch = cleaned.match(
    /^(.*?)\[MEDIA:(image|video|audio|document|sticker)\]([^\s:]+)(?::([^\n]+))?(?:\n([\s\S]*))?$/i
  );
  if (mediaMatch) {
    const [, prefix, rawType, messageId, extraName, caption] = mediaMatch;
    const type = rawType.toLowerCase();
    const mediaUrl = `/api/baileys/media?messageId=${encodeURIComponent(messageId)}`;
    const fileName = (extraName || (type === "image" ? "Imagem" : type === "audio" ? "Áudio" : type === "video" ? "Vídeo" : "Arquivo")).trim();

    if (options?.compact) {
      const typeLabel =
        type === "image"
          ? "📷 Imagem"
          : type === "audio"
          ? "🎵 Áudio"
          : type === "video"
          ? "🎬 Vídeo"
          : type === "sticker"
          ? "✨ Figurinha"
          : `📎 ${fileName}`;
      return (
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground/90 not-italic">
          {prefix ? <span>{prefix.trim()} </span> : null}
          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">
            {typeLabel}
          </span>
          {caption ? <span className="truncate">{caption.trim()}</span> : null}
        </span>
      );
    }

    const cat = getFileCategory(fileName, type === "document" ? "" : `${type}/*`);
    const badge = getCategoryBadge(cat, fileName);
    const BadgeIcon = badge.icon;

    return (
      <div className="space-y-2">
        {prefix && prefix.trim() && (
          <p className="text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap break-words">
            {prefix.trim()}
          </p>
        )}
        {(type === "image" || type === "sticker") && (
          <a
            href={mediaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-block max-w-full overflow-hidden rounded-xl border border-border bg-muted/20 hover:border-primary/50 transition-colors shadow-2xs"
          >
            <img
              src={mediaUrl}
              alt={fileName}
              className="max-h-56 max-w-full object-contain rounded-xl block"
              loading="lazy"
            />
          </a>
        )}
        {type === "audio" && (
          <div className="rounded-xl border border-border bg-card p-2.5 max-w-xs shadow-2xs space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
              Áudio do Atendimento
            </span>
            <AudioWithSpeed src={mediaUrl} className="w-full" audioClassName="h-8 flex-1 min-w-0" />
          </div>
        )}
        {type === "video" && (
          <div className="overflow-hidden rounded-xl border border-border bg-black/5 max-w-sm shadow-2xs">
            <video controls preload="metadata" src={mediaUrl} className="max-h-56 w-full object-contain" />
          </div>
        )}
        {type === "document" && (
          <a
            href={mediaUrl}
            download={fileName}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 max-w-sm shadow-2xs hover:border-primary/50 hover:bg-muted/30 transition-colors no-underline group"
          >
            <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${badge.color}`}>
              <BadgeIcon className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-bold text-foreground group-hover:text-primary transition-colors">
                {fileName}
              </p>
              <p className="text-[10px] text-muted-foreground uppercase font-semibold tracking-wide">
                {badge.label}
              </p>
            </div>
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
              <Download className="h-4 w-4" />
            </div>
          </a>
        )}
        {caption && caption.trim() && (
          <p className="text-xs text-foreground leading-relaxed whitespace-pre-wrap break-words">
            {caption.trim()}
          </p>
        )}
      </div>
    );
  }

  return cleaned;
}

export interface DealNoteEditEntry {
  editedAt: string;
  operatorId: string | null;
  operatorName: string;
}

export function formatNoteEditTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime())) return "Data não informada";
  return parsed.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function renderMarkdownContent(text: string) {
  if (!text) return null;

  const normalized = normalizeMultilineMarkdown(text);
  const lines = normalized.split("\n");
  const nodes: React.ReactNode[] = [];
  let currentList: { type: "ul" | "ol"; items: string[] } | null = null;

  const flushList = () => {
    if (!currentList) return;
    if (currentList.type === "ul") {
      nodes.push(
        <ul key={`ul-${nodes.length}`} className="my-1 ml-4 list-disc space-y-0.5 text-foreground leading-relaxed">
          {currentList.items.map((it, idx) => (
            <li key={idx}>{renderInlineMarkdown(it)}</li>
          ))}
        </ul>
      );
    } else {
      nodes.push(
        <ol key={`ol-${nodes.length}`} className="my-1 ml-4 list-decimal space-y-0.5 text-foreground leading-relaxed">
          {currentList.items.map((it, idx) => (
            <li key={idx}>{renderInlineMarkdown(it)}</li>
          ))}
        </ol>
      );
    }
    currentList = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const bulletMatch = rawLine.match(/^\s*[-*•]\s+(.*)$/);
    const numMatch = rawLine.match(/^\s*\d+[\.\)]\s+(.*)$/);

    if (bulletMatch) {
      if (currentList && currentList.type !== "ul") flushList();
      if (!currentList) currentList = { type: "ul", items: [] };
      currentList.items.push(bulletMatch[1]);
    } else if (numMatch) {
      if (currentList && currentList.type !== "ol") flushList();
      if (!currentList) currentList = { type: "ol", items: [] };
      currentList.items.push(numMatch[1]);
    } else {
      flushList();
      if (rawLine.trim() === "") {
        nodes.push(<div key={`blank-${i}`} className="h-2" />);
      } else {
        nodes.push(
          <div key={`p-${i}`} className="leading-relaxed">
            {renderInlineMarkdown(rawLine)}
          </div>
        );
      }
    }
  }
  flushList();

  return <div className="space-y-1">{nodes}</div>;
}

function serializeRichNoteNode(
  node: Node,
  ctx: { bold?: boolean; italic?: boolean; href?: string } = {}
): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const raw = (node.textContent || "").replace(/\u00A0/g, " ");
    if (!raw) return "";
    return raw
      .split("\n")
      .map((segment) => {
        if (!segment.trim()) return segment;
        const leadMatch = segment.match(/^\s*/);
        const trailMatch = segment.match(/\s*$/);
        const lead = leadMatch ? leadMatch[0] : "";
        const trail = trailMatch ? trailMatch[0] : "";
        const core = segment.trim();
        let formatted = core;
        if (ctx.bold && ctx.italic) {
          formatted = `***${core}***`;
        } else if (ctx.bold) {
          formatted = `**${core}**`;
        } else if (ctx.italic) {
          formatted = `*${core}*`;
        }
        if (ctx.href) {
          formatted = `[${formatted}](${ctx.href})`;
        }
        return `${lead}${formatted}${trail}`;
      })
      .join("\n");
  }

  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toUpperCase();

  // Bloco inline de anexo inserido na posição do cursor
  const noteFileUrl = el.getAttribute("data-note-file-url");
  if (noteFileUrl) {
    const noteFileName = el.getAttribute("data-note-file-name") || "Arquivo";
    const noteFileSize = Number(el.getAttribute("data-note-file-size") || 0);
    const sizeLabel = noteFileSize > 0 ? ` (${formatBytes(noteFileSize)})` : "";
    return `\n[📎 ${noteFileName}${sizeLabel}](${noteFileUrl})\n`;
  }

  if (tag === "BR") return "\n";
  if (tag === "IMG") {
    const src = el.getAttribute("src") || "";
    const alt = el.getAttribute("alt") || "Imagem anexada";
    if (src && !src.startsWith("data:") && !src.startsWith("blob:")) {
      return `\n![${alt}](${src})\n`;
    }
    return "";
  }

  const styleWeight = el.style?.fontWeight || "";
  const isBoldTag =
    tag === "B" ||
    tag === "STRONG" ||
    styleWeight === "bold" ||
    Number(styleWeight) >= 600;
  const isItalicTag =
    tag === "I" ||
    tag === "EM" ||
    el.style?.fontStyle === "italic";
  const hrefAttr = tag === "A" ? el.getAttribute("href") || "https://" : ctx.href;

  const nextCtx = {
    bold: ctx.bold || isBoldTag,
    italic: ctx.italic || isItalicTag,
    href: hrefAttr,
  };

  if (tag === "UL") {
    const items: string[] = [];
    Array.from(el.children).forEach((child) => {
      if (child.tagName.toUpperCase() === "LI") {
        const itemText = Array.from(child.childNodes)
          .map((c) => serializeRichNoteNode(c, nextCtx))
          .join("")
          .replace(/\n+/g, " ")
          .trim();
        if (itemText) items.push(`- ${itemText}`);
      }
    });
    return items.length > 0 ? `\n${items.join("\n")}\n` : "";
  }

  if (tag === "OL") {
    const items: string[] = [];
    let counter = 1;
    Array.from(el.children).forEach((child) => {
      if (child.tagName.toUpperCase() === "LI") {
        const itemText = Array.from(child.childNodes)
          .map((c) => serializeRichNoteNode(c, nextCtx))
          .join("")
          .replace(/\n+/g, " ")
          .trim();
        if (itemText) {
          items.push(`${counter}. ${itemText}`);
          counter++;
        }
      }
    });
    return items.length > 0 ? `\n${items.join("\n")}\n` : "";
  }

  const inner = Array.from(el.childNodes)
    .map((child) => serializeRichNoteNode(child, nextCtx))
    .join("");

  if (tag === "DIV" || tag === "P" || tag === "LI") {
    return `\n${inner}\n`;
  }

  return inner;
}

export function serializeRichNoteToMarkdown(root: HTMLElement): string {
  const raw = Array.from(root.childNodes)
    .map((child) => serializeRichNoteNode(child, {}))
    .join("");

  return raw
    .split("\n")
    .map((line) =>
      line
        .replace(/\*\*([ \t]*)\*\*/g, "$1")
        .replace(/(?<!\*)\*([ \t]*)\*(?!\*)/g, "$1")
        .trimEnd()
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function formatContactPhone(phone?: string | null) {
  if (!phone) return "";
  let digits = phone.replace(/\D/g, "");
  if (digits.length >= 20 && digits.length % 2 === 0) {
    const half = digits.length / 2;
    if (digits.substring(0, half) === digits.substring(half)) {
      digits = digits.substring(0, half);
    }
  }
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
    digits = digits.substring(2);
  }
  if (digits.length === 11) {
    return `(${digits.substring(0, 2)}) ${digits.substring(2, 7)}-${digits.substring(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.substring(0, 2)}) ${digits.substring(2, 6)}-${digits.substring(6)}`;
  }
  return phone;
}

function getAccountNameScaleStyle(name?: string | null): React.CSSProperties {
  if (!name) return { fontSize: "0.75rem", lineHeight: "1rem" };
  const len = name.trim().length;
  if (len > 38) return { fontSize: "0.625rem", lineHeight: "0.75rem" }; // 10px
  if (len > 26) return { fontSize: "0.6875rem", lineHeight: "0.85rem" }; // 11px
  if (len > 18) return { fontSize: "0.71875rem", lineHeight: "0.9rem" }; // 11.5px
  return { fontSize: "0.75rem", lineHeight: "1rem" }; // 12px
}

interface DealDetailModalProps {
  dealId: string | null;
  isOpen?: boolean;
  onClose: () => void;
  onDealUpdated?: (updatedDeal?: any) => void;
  onOpenConversation?: (conversationId: string) => void;
  onOpenDeal?: (dealId: string) => void;
  pipelineStages?: Array<{ id: string; name: string; orderIndex: number }>;
  operatorsMap?: Map<string, string> | Record<string, string>;
  operators?: Array<{ id: string; name: string; avatar?: string | null }>;
  backLabel?: string;
  backHref?: string;
  initialTab?:
    | "history"
    | "tasks"
    | "conversations"
    | "evidence"
    | "deals"
    | "freight"
    | "products"
    | "files"
    | "questionnaires"
    | "emails";
  preferredContactId?: string;
}

const EMPTY_PIPELINE_STAGES: Array<{ id: string; name: string; orderIndex: number }> = [];
const NOOP_CALLBACK = () => {};

function getTaskTypeMeta(type?: string | null) {
  switch ((type || "").toLowerCase()) {
    case "call":
      return { label: "Ligação", icon: Phone };
    case "email":
      return { label: "E-mail", icon: Mail };
    case "meeting":
      return { label: "Reunião", icon: Users };
    case "lunch":
    case "launch":
      return { label: "Almoço", icon: Utensils };
    case "visit":
      return { label: "Visita", icon: MapPin };
    case "whatsapp":
      return { label: "WhatsApp", icon: MessageCircle };
    case "note":
      return { label: "Anotação", icon: FileText };
    case "task":
    default:
      return { label: "Tarefa", icon: CheckSquare };
  }
}

export function DealDetailModal({
  dealId,
  isOpen = true,
  onClose,
  onDealUpdated = NOOP_CALLBACK,
  onOpenConversation = NOOP_CALLBACK,
  onOpenDeal,
  pipelineStages = EMPTY_PIPELINE_STAGES,
  operatorsMap: propOperatorsMap,
  operators: propOperators,
  backLabel,
  backHref,
  initialTab,
  preferredContactId,
}: DealDetailModalProps) {
  let chatContext: any = null;
  try {
    chatContext = useChat();
  } catch (e) {
    // Fallback gracioso caso renderizado fora do ChatProvider
  }
  const operatorProfile = chatContext?.operatorProfile;
  const canSendSupervisorWhisper = Boolean(
    chatContext?.sessionRole === "admin" ||
      (chatContext?.sessionPermissions?.views?.monitor === true &&
        (chatContext?.sessionPermissions?.monitor?.canAccessLive === true ||
          chatContext?.sessionPermissions?.monitor?.canAccessAlerts === true ||
          chatContext?.sessionPermissions?.monitor?.canAccessAudits === true ||
          chatContext?.sessionPermissions?.monitor?.canAccessTasks === true)),
  );
  const [isWhisperModalOpen, setIsWhisperModalOpen] = useState(false);
  const effectiveCrmPerms =
    chatContext?.sessionPermissions ??
    (chatContext?.currentGroup ? normalizeGroupPermissions(chatContext.currentGroup) : null);
  const canDuplicateDeal = hasCrmPermission(
    effectiveCrmPerms,
    "canCreateDeals",
    chatContext?.sessionRole ?? undefined,
  );
  const canDeleteDeal = hasCrmPermission(
    effectiveCrmPerms,
    "canDeleteDeals",
    chatContext?.sessionRole ?? undefined,
  );
  const [isDuplicateModalOpen, setIsDuplicateModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const operators = React.useMemo(() => {
    const merged = new Map<string, any>();
    if (Array.isArray(chatContext?.operators)) {
      for (const op of chatContext.operators) {
        if (op?.id) merged.set(op.id, op);
      }
    }
    if (Array.isArray(propOperators)) {
      for (const op of propOperators) {
        if (op?.id) {
          const prev = merged.get(op.id);
          merged.set(op.id, { ...prev, ...op, avatar: op.avatar || prev?.avatar || null });
        }
      }
    }
    return sortAlphabeticallyByName(Array.from(merged.values()));
  }, [chatContext?.operators, propOperators]);

  const operatorsMap = React.useMemo(() => {
    const entries: Array<{ id: string; name: string }> = [];
    const seen = new Set<string>();
    if (propOperatorsMap instanceof Map && propOperatorsMap.size > 0) {
      for (const [id, name] of propOperatorsMap.entries()) {
        if (id && name && !seen.has(id)) {
          seen.add(id);
          entries.push({ id, name: String(name) });
        }
      }
    } else if (propOperatorsMap && !(propOperatorsMap instanceof Map)) {
      for (const [id, name] of Object.entries(propOperatorsMap)) {
        if (id && name && !seen.has(id)) {
          seen.add(id);
          entries.push({ id, name: String(name) });
        }
      }
    }
    for (const op of operators) {
      if (op?.id && op?.name && !seen.has(op.id)) {
        seen.add(op.id);
        entries.push({ id: op.id, name: String(op.name) });
      }
    }
    const sortedEntries = sortAlphabeticallyByName(entries);
    const map = new Map<string, string>();
    for (const entry of sortedEntries) {
      map.set(entry.id, entry.name);
    }
    return map;
  }, [propOperatorsMap, operators]);

  const taskModalOperators = React.useMemo(
    () => Array.from(operatorsMap.entries()).map(([id, name]) => ({ id, name })),
    [operatorsMap],
  );

  const initialCachedDeal = getCachedDealDetailSync(dealId)?.deal || null;
  const dealPreview = getDealPreviewSync(dealId);
  const [loading, setLoading] = useState(() => !initialCachedDeal);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deal, setDeal] = useState<any>(() => initialCachedDeal);
  const dealRef = React.useRef<any>(initialCachedDeal);
  dealRef.current = deal;
  const whisperDefaultDeal = React.useMemo(
    () =>
      deal?.id
        ? {
            id: deal.id,
            title: deal.title || "Negociação",
            stageName: deal.stage?.name || null,
            operatorId: deal.operatorId || null,
          }
        : null,
    [deal?.id, deal?.title, deal?.stage?.name, deal?.operatorId],
  );
  const handleCloseWhisperModal = React.useCallback(() => {
    setIsWhisperModalOpen(false);
  }, []);
  const [customFieldDraft, setCustomFieldDraft] = useState<Record<string, unknown>>(() =>
    ((initialCachedDeal?.customFields || {}) as Record<string, unknown>)
  );
  const savedDealCustomFieldsRef = React.useRef<Record<string, unknown>>(
    ((initialCachedDeal?.customFields || {}) as Record<string, unknown>)
  );
  const latestDealCustomFieldsDraftRef = React.useRef<Record<string, unknown>>(
    ((initialCachedDeal?.customFields || {}) as Record<string, unknown>)
  );
  const [savingDealCustomFields, setSavingDealCustomFields] = useState(false);
  const [savedDealCustomFields, setSavedDealCustomFields] = useState(false);
  const dealCustomFieldsTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const incoming = (deal?.customFields || {}) as Record<string, unknown>;
    savedDealCustomFieldsRef.current = incoming;
    if (!dealCustomFieldsTimerRef.current && !savingDealCustomFields) {
      setCustomFieldDraft(incoming);
      latestDealCustomFieldsDraftRef.current = incoming;
    }
  }, [deal?.id, deal?.customFields]);

  type DealDetailTabId =
    | "history"
    | "tasks"
    | "conversations"
    | "evidence"
    | "deals"
    | "freight"
    | "products"
    | "files"
    | "questionnaires"
    | "emails";
  const DEAL_DETAIL_TABS: readonly DealDetailTabId[] = [
    "history",
    "tasks",
    "conversations",
    "evidence",
    "deals",
    "freight",
    "products",
    "files",
    "questionnaires",
    "emails",
  ];
  const isStandaloneDealRoute =
    typeof window !== "undefined" && window.location.pathname.startsWith("/crm/deals/");
  const [activeTab, setActiveTab] = useState<DealDetailTabId>(() => {
    if (initialTab && DEAL_DETAIL_TABS.includes(initialTab)) return initialTab;
    if (isStandaloneDealRoute) {
      return (
        readUrlSearchParam<DealDetailTabId>("tab", {
          allowed: DEAL_DETAIL_TABS,
          fallback: "history",
        }) || "history"
      );
    }
    return "history";
  });

  const [mobileSection, setMobileSection] = useState<"summary" | "workspace">(() => {
    if (initialTab && DEAL_DETAIL_TABS.includes(initialTab)) return "workspace";
    if (isStandaloneDealRoute) {
      const urlTab = readUrlSearchParam<DealDetailTabId>("tab", {
        allowed: DEAL_DETAIL_TABS,
      });
      if (urlTab) return "workspace";
    }
    return "summary";
  });
  const [isMobileStagesExpanded, setIsMobileStagesExpanded] = useState(false);
  const mobileNavScrollRef = useHorizontalActiveTabScroll<HTMLDivElement>(
    mobileSection === "summary" ? "summary" : activeTab,
  );

  useEffect(() => {
    setIsMobileStagesExpanded(false);
    if (initialTab && DEAL_DETAIL_TABS.includes(initialTab)) {
      setMobileSection("workspace");
      return;
    }
    if (isStandaloneDealRoute) {
      const urlTab = readUrlSearchParam<DealDetailTabId>("tab", {
        allowed: DEAL_DETAIL_TABS,
      });
      setMobileSection(urlTab ? "workspace" : "summary");
      return;
    }
    setMobileSection("summary");
  }, [dealId]);

  useEffect(() => {
    if (initialTab && DEAL_DETAIL_TABS.includes(initialTab)) {
      setActiveTab(initialTab);
      setMobileSection("workspace");
    }
  }, [initialTab]);

  useSyncSearchParamWithState<DealDetailTabId>("tab", activeTab, setActiveTab, {
    defaultValue: "history",
    allowed: DEAL_DETAIL_TABS,
    enabled: isOpen && isStandaloneDealRoute,
  });

  const buildTabHref = (tab: DealDetailTabId) =>
    buildDealRoutePath(deal?.id || dealId, {
      from:
        typeof window !== "undefined"
          ? ((readUrlSearchParam("from", {
              allowed: ["crm", "chat", "valentina", "tasks", "contacts"] as const,
            }) as "crm" | "chat" | "valentina" | "tasks" | "contacts" | undefined) ?? undefined)
          : undefined,
      tab,
    });
  const [freightQuotesCount, setFreightQuotesCount] = useState(0);
  const isTecfagTenant = (chatContext?.tenant || deal?.tenantId) === "tecfag";
  const [devFeatureModal, setDevFeatureModal] = useState<string | null>(null);
  const [celebrationData, setCelebrationData] = useState<SaleCelebrationData | null>(null);

  // Drawer de Adicionar/Gerenciar Contato e Empresa
  const [isAddContactDrawerOpen, setIsAddContactDrawerOpen] = useState(false);
  const [editingContactIdForDrawer, setEditingContactIdForDrawer] = useState<string | null>(null);
  const [isLinkAccountDrawerOpen, setIsLinkAccountDrawerOpen] = useState(false);
  const [linkAccountDrawerMode, setLinkAccountDrawerMode] = useState<"search" | "create" | "edit">("search");
  const [openingChatContactId, setOpeningChatContactId] = useState<string | null>(null);
  const autoOpenedMissingContactRef = React.useRef<string | null>(null);

  const isMissingRequiredContact = Boolean(
    !loading &&
    deal &&
    deal.id === dealId &&
    (!Array.isArray(deal.contacts) || deal.contacts.length === 0)
  );

  const requireLinkedContactBeforeMutation = (): boolean => {
    const activeContacts = (dealRef.current || deal)?.contacts;
    if (!Array.isArray(activeContacts) || activeContacts.length === 0) {
      toast.error(
        "Esta negociação não possui contato vinculado. Vincule ou cadastre um contato para alterar o card."
      );
      setEditingContactIdForDrawer(null);
      setIsAddContactDrawerOpen(true);
      return false;
    }
    return true;
  };

  useEffect(() => {
    if (!isOpen || !dealId) {
      autoOpenedMissingContactRef.current = null;
      return;
    }
    if (isMissingRequiredContact && autoOpenedMissingContactRef.current !== dealId) {
      autoOpenedMissingContactRef.current = dealId;
      setEditingContactIdForDrawer(null);
      setIsAddContactDrawerOpen(true);
    }
  }, [isOpen, dealId, isMissingRequiredContact]);

  const handleOpenChatForContact = async (
    contactId: string,
    phoneTarget?: { contactPhoneId?: string | null; phone?: string | null },
  ) => {
    const loadingKey = phoneTarget?.contactPhoneId
      ? `${contactId}:${phoneTarget.contactPhoneId}`
      : phoneTarget?.phone
        ? `${contactId}:${phoneTarget.phone}`
        : contactId;
    setOpeningChatContactId(loadingKey);
    try {
      const res = await fetch(`/api/contacts/${encodeURIComponent(contactId)}/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          dealId: deal?.id,
          contactPhoneId: phoneTarget?.contactPhoneId || undefined,
          phone: phoneTarget?.phone || undefined,
          autoCapture: false,
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Erro ao abrir conversa.");
      }
      const data = await res.json();
      if (data.conversationId) {
        onOpenConversation(data.conversationId);
      }
    } catch (err: any) {
      toast.error(err.message || "Não foi possível abrir o chat.");
    } finally {
      setOpeningChatContactId(null);
    }
  };

  const handleOpenMiniChatForContact = async (
    contactId: string,
    contactName?: string,
    contactPhone?: string,
    contactPhoneId?: string | null,
  ) => {
    window.dispatchEvent(
      new CustomEvent("crm:open-mini-chat", {
        detail: {
          contactId,
          contactPhoneId: contactPhoneId || undefined,
          dealId: deal?.id,
          name: contactName,
          phone: contactPhone,
        },
      }),
    );
  };

  // Edição rápida de título e valor
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [isEditingValue, setIsEditingValue] = useState(false);
  const [editValue, setEditValue] = useState("");

  // Arquivos
  const [uploadingFile, setUploadingFile] = useState(false);
  const [uploadingFilesCount, setUploadingFilesCount] = useState(0);
  const [deletingFileIds, setDeletingFileIds] = useState<string[]>([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [previewFile, setPreviewFile] = useState<DealFileItem | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [filesCategoryFilter, setFilesCategoryFilter] = useState<
    "all" | "image" | "video" | "spreadsheet" | "pdf" | "document" | "archive" | "other"
  >("all");
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // Questionários
  const [questTitle, setQuestTitle] = useState("Qualificação Comercial & Briefing Técnico");
  const [questVolume, setQuestVolume] = useState("");
  const [questApplication, setQuestApplication] = useState("");
  const [questHasSample, setQuestHasSample] = useState("Sim");
  const [questForecast, setQuestForecast] = useState("");
  const [savingQuest, setSavingQuest] = useState(false);

  // Priorização IA
  const [calculatingPriority, setCalculatingPriority] = useState(false);

  // Produtos e Catálogo
  const [catalogProducts, setCatalogProducts] = useState<any[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [selectedCatalogId, setSelectedCatalogId] = useState("");
  const [catalogPickerOpen, setCatalogPickerOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogGroupFilter, setCatalogGroupFilter] = useState<CrmProductGroupFilter>("all");
  const [newProductName, setNewProductName] = useState("");
  const [newProductQty, setNewProductQty] = useState("1");
  const [newProductUnitPrice, setNewProductUnitPrice] = useState("");
  const [newProductDiscount, setNewProductDiscount] = useState("");
  const [newProductDiscountMode, setNewProductDiscountMode] = useState<"percent" | "amount">("percent");
  const [newProductNotes, setNewProductNotes] = useState("");
  const [addingProduct, setAddingProduct] = useState(false);

  // Edição de Desconto em Item Cadastrado e Desconto Geral
  const [editingDiscountItemId, setEditingDiscountItemId] = useState<string | null>(null);
  const [itemDiscountMode, setItemDiscountMode] = useState<"percent" | "amount" | "final">("percent");
  const [itemDiscountInput, setItemDiscountInput] = useState("");
  const [savingItemDiscount, setSavingItemDiscount] = useState(false);

  const [globalDiscountOpen, setGlobalDiscountOpen] = useState(false);
  const [globalDiscountMode, setGlobalDiscountMode] = useState<"percent" | "amount">("percent");
  const [globalDiscountInput, setGlobalDiscountInput] = useState("");
  const [savingGlobalDiscount, setSavingGlobalDiscount] = useState(false);

  // Proposta Comercial
  const [showProposalModal, setShowProposalModal] = useState(false);
  const [proposalTitle, setProposalTitle] = useState("");
  const [proposalPaymentTerms, setProposalPaymentTerms] = useState("À vista / Boleto bancário 30 dias");
  const [proposalDeliveryTerms, setProposalDeliveryTerms] = useState("FOB - Retirada na fábrica ou frete a combinar");
  const [proposalValidityDays, setProposalValidityDays] = useState(15);
  const [generatingProposal, setGeneratingProposal] = useState(false);

  // Ações de Ganho/Perda/Pausa e Finalização/Conversão Pós-Venda
  const [showWinPrompt, setShowWinPrompt] = useState(false);
  const [winReason, setWinReason] = useState("");
  const [resolutionOutcome, setResolutionOutcome] = useState("");
  const [isRetentionSaved, setIsRetentionSaved] = useState(false);
  const [pendingWinStage, setPendingWinStage] = useState<{ id: string; name: string } | null>(null);
  const [showLossPrompt, setShowLossPrompt] = useState(false);
  const [lossReason, setLossReason] = useState("");
  const [pendingLossStage, setPendingLossStage] = useState<{ id: string; name: string } | null>(null);
  const [showPausePrompt, setShowPausePrompt] = useState(false);
  const [pauseReason, setPauseReason] = useState("");

  // Conversão Pós-Venda / Suporte -> Oportunidade Comercial
  const [isConvertModalOpen, setIsConvertModalOpen] = useState(false);
  const [convertTargetPipelineId, setConvertTargetPipelineId] = useState("");
  const [convertTargetStageId, setConvertTargetStageId] = useState("");
  const [convertTitle, setConvertTitle] = useState("");
  const [convertOperatorId, setConvertOperatorId] = useState("__none__");
  const [convertNote, setConvertNote] = useState("");
  const [convertingToCommercial, setConvertingToCommercial] = useState(false);

  // Diálogo para vincular conversa na aba Conversas
  const [showLinkConvModal, setShowLinkConvModal] = useState(false);
  const [searchConvQuery, setSearchConvQuery] = useState("");
  const [searchingConvs, setSearchingConvs] = useState(false);
  const [availableConvs, setAvailableConvs] = useState<any[]>([]);

  // Criação de Nova Atividade / Tarefa / Nota
  const [isCreateTaskModalOpen, setIsCreateTaskModalOpen] = useState(false);
  const [newActivityType, setNewActivityType] = useState<"note" | "task" | "call" | "meeting">("note");
  const [newActivityTitle, setNewActivityTitle] = useState("");
  const [newActivityDesc, setNewActivityDesc] = useState("");
  const [newActivityDueDate, setNewActivityDueDate] = useState("");
  const [submittingActivity, setSubmittingActivity] = useState(false);

  // Sub-abas e ações de atividades
  const [tasksSubTab, setTasksSubTab] = useState<"pending" | "completed" | "cancelled" | "notes">("pending");
  const [historyFilter, setHistoryFilter] = useState<"all" | "event" | "activity" | "proposal" | "evidence" | "file" | "email" | "questionnaire" | "conversion" | "opportunity" | "automation" | "commercial">("all");
  const [historySourceFilter, setHistorySourceFilter] = useState<"all" | "conversas" | "crm" | "marketing">("all");
  const [journeySelection, setJourneySelection] = useState({ dealId: "", contactId: "" });
  const [journeyEnabledFor, setJourneyEnabledFor] = useState("");
  const journeyViewerScope = JSON.stringify([chatContext?.isAuthenticated, chatContext?.currentOperatorId, chatContext?.sessionRole, chatContext?.sessionPermissions?.crm, chatContext?.currentGroup?.permissions?.crm]);
  const journeyContext = JSON.stringify([chatContext?.tenant, journeyViewerScope, dealId]);
  const journeyContacts = (deal?.id === dealId ? deal.contacts || [] : []).map((entry: { contactId: string; isPrimary: boolean; contact: { id: string; name: string } })=>({ id: entry.contactId, name: entry.contact.name, isPrimary: entry.isPrimary }));
  const journeyContactId = journeySelection.dealId === dealId && journeyContacts.some((entry: { id: string })=>entry.id === journeySelection.contactId)
    ? journeySelection.contactId : journeyContacts.find((entry: { id: string }) => entry.id === preferredContactId)?.id || journeyContacts.find((entry: { isPrimary: boolean })=>entry.isPrimary)?.id || journeyContacts[0]?.id || "";
  const hasSavedRdJourney = Boolean(
    journeyContactId &&
      Array.isArray(deal?.savedRdJourneyContactIds) &&
      deal.savedRdJourneyContactIds.includes(journeyContactId)
  );
  const rdJourney = useRdMarketingJourney(chatContext?.tenant || null, dealId, journeyContactId || null,
    isOpen && activeTab === "history" && (historySourceFilter === "marketing" || ["conversion", "opportunity", "automation", "commercial"].includes(historyFilter) || journeyEnabledFor === journeyContext || hasSavedRdJourney), journeyViewerScope);
  const [isCreatingNote, setIsCreatingNote] = useState(false);
  const [inlineNoteText, setInlineNoteText] = useState("");
  const [notePendingFiles, setNotePendingFiles] = useState<File[]>([]);
  const [isSavingNote, setIsSavingNote] = useState(false);
  const noteFileInputRef = React.useRef<HTMLInputElement>(null);
  useTrainingSurface("deal", (step) => {
    if (loading || !deal) return false;
    const id = step.id;
    const isSummaryStep = [
      "crm.detail-edit",
      "crm.participants",
      "crm.account",
      "crm.custom-fields",
      "deal.core",
      "deal.participant-chats",
      "deal.account",
      "deal.custom-fields",
    ].includes(id);
    if (id === "crm.stages" || id === "deal.stages") {
      setIsMobileStagesExpanded(true);
    }
    setMobileSection(isSummaryStep ? "summary" : "workspace");
    setActiveTab(["crm.next-task", "crm.task-tabs", "crm.task-actions", "tasks.reschedule"].includes(id) ? "tasks" : id === "crm.conversations" ? "conversations" : id === "crm.evidence" ? "evidence" : id === "crm.products" ? "products" : ["crm.files", "crm.file-preview"].includes(id) ? "files" : "history");
    setIsAddContactDrawerOpen(id === "crm.participants");
    setIsLinkAccountDrawerOpen(id === "crm.account");
    setIsCreateTaskModalOpen(id === "crm.next-task");
    setIsCreatingNote(id === "crm.note");
    setIsEditingTitle(id === "crm.detail-edit");
    if (id === "crm.detail-edit") setEditTitle(deal.title);
    setShowWinPrompt(id === "crm.detail-outcomes");
    if (id === "crm.marketing-history") setHistorySourceFilter("marketing");
    else setHistorySourceFilter("all");
    return true;
  });
  const noteEditorRef = React.useRef<HTMLDivElement>(null);
  const savedNoteRangeRef = React.useRef<Range | null>(null);
  const [noteActiveFormats, setNoteActiveFormats] = useState({
    bold: false,
    italic: false,
    bullet: false,
    numbered: false,
  });
  const [isNoteLinkPromptOpen, setIsNoteLinkPromptOpen] = useState(false);
  const [noteLinkLabel, setNoteLinkLabel] = useState("");
  const [noteLinkUrl, setNoteLinkUrl] = useState("https://");
  const [isUploadingNoteInlineFile, setIsUploadingNoteInlineFile] = useState(false);
  const [isDraggingNoteEditor, setIsDraggingNoteEditor] = useState(false);

  const captureNoteSelectionRange = () => {
    const editor = noteEditorRef.current;
    if (!editor) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
      savedNoteRangeRef.current = sel.getRangeAt(0).cloneRange();
    }
  };

  const updateNoteToolbarState = () => {
    try {
      captureNoteSelectionRange();
      setNoteActiveFormats({
        bold: document.queryCommandState("bold"),
        italic: document.queryCommandState("italic"),
        bullet: document.queryCommandState("insertUnorderedList"),
        numbered: document.queryCommandState("insertOrderedList"),
      });
    } catch {
      // Ignora caso o documento não suporte queryCommandState no momento
    }
  };

  const syncNoteEditorState = () => {
    const editor = noteEditorRef.current;
    if (!editor) return;
    const serialized = serializeRichNoteToMarkdown(editor);
    setInlineNoteText(serialized);
    updateNoteToolbarState();
  };

  const handleFormatNote = (format: "bold" | "italic" | "bullet" | "numbered" | "link") => {
    const editor = noteEditorRef.current;
    if (!editor) return;

    if (format === "link") {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
        savedNoteRangeRef.current = sel.getRangeAt(0).cloneRange();
        const selectedText = sel.toString().trim();
        setNoteLinkLabel(selectedText || "");
      } else {
        savedNoteRangeRef.current = null;
        setNoteLinkLabel("");
      }
      setNoteLinkUrl("https://");
      setIsNoteLinkPromptOpen((prev) => !prev);
      return;
    }

    editor.focus();
    if (format === "bold") {
      document.execCommand("bold", false);
    } else if (format === "italic") {
      document.execCommand("italic", false);
    } else if (format === "bullet") {
      document.execCommand("insertUnorderedList", false);
    } else if (format === "numbered") {
      document.execCommand("insertOrderedList", false);
    }
    syncNoteEditorState();
  };

  const handleInsertNoteLink = () => {
    const editor = noteEditorRef.current;
    if (!editor) return;
    const rawUrl = noteLinkUrl.trim();
    if (!rawUrl || rawUrl === "https://" || rawUrl === "http://") {
      toast.error("Informe o endereço (URL) do link.");
      return;
    }
    const href =
      rawUrl.startsWith("http://") || rawUrl.startsWith("https://") || rawUrl.startsWith("mailto:")
        ? rawUrl
        : `https://${rawUrl}`;
    const label = noteLinkLabel.trim() || href;

    editor.focus();
    const sel = window.getSelection();
    if (savedNoteRangeRef.current && sel) {
      sel.removeAllRanges();
      sel.addRange(savedNoteRangeRef.current);
    }

    const anchorHtml = `<a href="${href.replace(/"/g, "&quot;")}" target="_blank" rel="noopener noreferrer" class="text-primary font-semibold underline">${label
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")}</a>&nbsp;`;
    document.execCommand("insertHTML", false, anchorHtml);

    setIsNoteLinkPromptOpen(false);
    setNoteLinkLabel("");
    setNoteLinkUrl("https://");
    savedNoteRangeRef.current = null;
    syncNoteEditorState();
  };

  const handleInsertFilesIntoNoteEditor = async (
    incoming: FileList | File[],
    dropPoint?: { x: number; y: number }
  ) => {
    if (!requireLinkedContactBeforeMutation()) return;
    const activeDeal = dealRef.current || deal;
    if (!activeDeal) return;
    const MAX_SIZE = 100 * 1024 * 1024;
    const validFiles: File[] = [];
    for (let i = 0; i < incoming.length; i++) {
      const f = incoming[i];
      if (!f || f.size === 0) continue;
      if (f.size > MAX_SIZE) {
        toast.error(`O arquivo "${f.name}" excede o limite de 100MB.`);
        continue;
      }
      if (!f.name || f.name === "image.png" || f.name === "blob") {
        const ext = (f.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "");
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        validFiles.push(new File([f], `anexo-${stamp}-${i + 1}.${ext}`, { type: f.type || "image/png" }));
      } else {
        validFiles.push(f);
      }
    }
    if (validFiles.length === 0) return;

    setIsUploadingNoteInlineFile(true);
    try {
      const formData = new FormData();
      for (const f of validFiles) {
        formData.append("files", f);
      }
      const uploadRes = await fetch(`/api/crm/deals/${activeDeal.id}/files`, {
        method: "POST",
        body: formData,
      });
      const uploadData = await uploadRes.json().catch(() => ({}));
      if (!uploadRes.ok) {
        throw new Error(uploadData.error || "Erro ao inserir arquivo na anotação.");
      }

      const uploadedFiles = Array.isArray(uploadData.files) ? uploadData.files : [];
      const editor = noteEditorRef.current;
      if (editor && uploadedFiles.length > 0) {
        editor.focus();
        const sel = window.getSelection();
        let targetRange: Range | null = null;

        if (dropPoint && typeof document.caretRangeFromPoint === "function") {
          const dropRange = document.caretRangeFromPoint(dropPoint.x, dropPoint.y);
          if (dropRange && editor.contains(dropRange.startContainer)) {
            targetRange = dropRange;
          }
        }
        if (!targetRange && savedNoteRangeRef.current && editor.contains(savedNoteRangeRef.current.startContainer)) {
          targetRange = savedNoteRangeRef.current;
        }
        if (targetRange && sel) {
          sel.removeAllRanges();
          sel.addRange(targetRange);
        }

        const htmlChunks: string[] = [];
        for (const uf of uploadedFiles) {
          const fileName = String(uf.fileName || "arquivo")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
          const fileUrl = String(uf.downloadUrl || uf.url || "").replace(/"/g, "&quot;");
          const imgUrl = String(uf.url || uf.downloadUrl || "").replace(/"/g, "&quot;");
          const fileSize = Number(uf.fileSize || 0);
          const sizeLabel = fileSize > 0 ? ` (${formatBytes(fileSize)})` : "";
          const cat = getFileCategory(uf.fileName || "", uf.mimeType || "");
          const badge = getCategoryBadge(cat, uf.fileName || "");

          if (cat === "image") {
            htmlChunks.push(
              `<div><img src="${imgUrl}" alt="${fileName}" class="my-1.5 max-h-56 max-w-full rounded-lg border border-border object-contain block" /></div><div><br></div>`
            );
          } else {
            htmlChunks.push(
              `<div contenteditable="false" data-note-file-url="${fileUrl}" data-note-file-name="${fileName}" data-note-file-size="${fileSize}" class="my-1.5 flex items-center justify-between gap-2.5 rounded-xl border border-border bg-muted/30 px-3 py-2 text-xs font-semibold text-foreground max-w-sm select-none shadow-2xs"><div class="flex items-center gap-2 min-w-0"><span class="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-bold text-primary uppercase shrink-0">${badge.label}</span><span class="truncate font-bold text-foreground">${fileName}</span><span class="text-[10px] text-muted-foreground shrink-0">${sizeLabel}</span></div></div><div><br></div>`
            );
          }
        }

        if (htmlChunks.length > 0) {
          document.execCommand("insertHTML", false, htmlChunks.join(""));
          syncNoteEditorState();
          captureNoteSelectionRange();
        }
      }

      void loadDealDetail(true, true);
    } catch (err: any) {
      toast.error(err.message || "Não foi possível inserir o arquivo na anotação.");
    } finally {
      setIsUploadingNoteInlineFile(false);
    }
  };

  const handleAddNoteFiles = (incoming: FileList | File[], dropPoint?: { x: number; y: number }) => {
    void handleInsertFilesIntoNoteEditor(incoming, dropPoint);
  };

  const handleRemoveNotePendingFile = (idx: number) => {
    setNotePendingFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleNotePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const clipboard = e.clipboardData;
    if (!clipboard) return;
    const files: File[] = [];
    if (clipboard.files && clipboard.files.length > 0) {
      for (let i = 0; i < clipboard.files.length; i++) {
        const f = clipboard.files[i];
        if (f && f.size > 0) files.push(f);
      }
    } else if (clipboard.items && clipboard.items.length > 0) {
      for (let i = 0; i < clipboard.items.length; i++) {
        const item = clipboard.items[i];
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f && f.size > 0) files.push(f);
        }
      }
    }

    if (files.length > 0) {
      const plainText = clipboard.getData("text/plain") || "";
      const htmlText = clipboard.getData("text/html") || "";
      const isRichTableCopy = plainText.trim().length > 0 && htmlText.includes("<table");
      if (!isRichTableCopy) {
        e.preventDefault();
        captureNoteSelectionRange();
        void handleInsertFilesIntoNoteEditor(files);
        return;
      }
    }
    setTimeout(syncNoteEditorState, 10);
  };

  const handleSaveInlineNote = async () => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    setIsSavingNote(true);
    try {
      // 1. Se houver imagens data: ou blob: coladas diretamente no DOM do editor, converte-as em File para upload real
      const inlineDataFiles: Array<{ file: File; imgEl: HTMLImageElement }> = [];
      if (noteEditorRef.current) {
        const imgs = Array.from(noteEditorRef.current.querySelectorAll("img"));
        for (let i = 0; i < imgs.length; i++) {
          const img = imgs[i];
          const src = img.getAttribute("src") || "";
          if (src.startsWith("data:") || src.startsWith("blob:")) {
            try {
              const resp = await fetch(src);
              const blob = await resp.blob();
              if (blob.size > 0) {
                const ext = (blob.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "");
                const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
                const f = new File([blob], `imagem-anotacao-${stamp}-${i + 1}.${ext}`, {
                  type: blob.type || "image/png",
                });
                inlineDataFiles.push({ file: f, imgEl: img });
              }
            } catch {
              // Ignora caso não seja possível converter o blob/data URL
            }
          }
        }
      }

      if (inlineDataFiles.length > 0) {
        const inlineForm = new FormData();
        inlineDataFiles.forEach(({ file }) => inlineForm.append("files", file));
        const uploadRes = await fetch(`/api/crm/deals/${deal.id}/files`, {
          method: "POST",
          body: inlineForm,
        });
        if (uploadRes.ok) {
          const uploadData = await uploadRes.json();
          const uploadedList = Array.isArray(uploadData.files) ? uploadData.files : [];
          inlineDataFiles.forEach(({ imgEl, file }, idx) => {
            const uploaded = uploadedList[idx];
            if (uploaded?.url) {
              imgEl.setAttribute("src", uploaded.url);
              imgEl.setAttribute("alt", uploaded.fileName || file.name);
            }
          });
        }
      }

      // 2. Faz upload dos arquivos/fotos anexados na lista de pendentes da anotação
      const uploadedMarkdownLines: string[] = [];
      if (notePendingFiles.length > 0) {
        const formData = new FormData();
        for (const f of notePendingFiles) {
          formData.append("files", f);
        }
        const uploadRes = await fetch(`/api/crm/deals/${deal.id}/files`, {
          method: "POST",
          body: formData,
        });
        const uploadData = await uploadRes.json().catch(() => ({}));
        if (!uploadRes.ok) {
          throw new Error(uploadData.error || "Erro ao enviar arquivos anexados na anotação.");
        }
        const uploadedFiles = Array.isArray(uploadData.files) ? uploadData.files : [];
        for (const uf of uploadedFiles) {
          const cat = getFileCategory(uf.fileName || "", uf.mimeType || "");
          if (cat === "image") {
            uploadedMarkdownLines.push(`![${uf.fileName}](${uf.url})`);
          } else {
            const sizeLabel = uf.fileSize ? ` (${formatBytes(uf.fileSize)})` : "";
            uploadedMarkdownLines.push(`[📎 ${uf.fileName}${sizeLabel}](${uf.downloadUrl || uf.url})`);
          }
        }
      }

      const editorMarkdown = noteEditorRef.current
        ? serializeRichNoteToMarkdown(noteEditorRef.current)
        : inlineNoteText.trim();
      const combinedMarkdown = [editorMarkdown.trim(), ...uploadedMarkdownLines]
        .filter(Boolean)
        .join("\n\n");

      if (!combinedMarkdown.trim()) {
        setIsSavingNote(false);
        return;
      }

      const res = await fetch(`/api/crm/deals/${deal.id}/activities`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "note",
          title: "Anotação",
          description: combinedMarkdown.trim(),
          status: "completed",
          completed: true,
        }),
      });

      if (!res.ok) {
        throw new Error("Erro ao salvar anotação.");
      }

      toast.success("Anotação salva no histórico!");
      if (noteEditorRef.current) {
        noteEditorRef.current.innerHTML = "";
      }
      setInlineNoteText("");
      setNotePendingFiles([]);
      setIsNoteLinkPromptOpen(false);
      setIsCreatingNote(false);
      loadDealDetail(true);
    } catch (err: any) {
      console.error("[DealDetailModal] Erro ao salvar anotação inline:", err);
      toast.error(err.message || "Falha ao salvar anotação.");
    } finally {
      setIsSavingNote(false);
    }
  };

  useEffect(() => {
    if (isCreatingNote) {
      setTimeout(() => {
        noteEditorRef.current?.focus();
      }, 20);
    } else {
      setIsNoteLinkPromptOpen(false);
      setNotePendingFiles([]);
      setNoteActiveFormats({ bold: false, italic: false, bullet: false, numbered: false });
    }
  }, [isCreatingNote]);

  // ── Edição inline de anotações já publicadas no card (com histórico cumulativo) ──
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState("");
  const [editingNoteOriginalText, setEditingNoteOriginalText] = useState("");
  const [isSavingEditedNote, setIsSavingEditedNote] = useState(false);
  const [isUploadingEditNoteFile, setIsUploadingEditNoteFile] = useState(false);
  const [pinningNoteId, setPinningNoteId] = useState<string | null>(null);
  const editNoteTextareaRef = React.useRef<HTMLTextAreaElement>(null);
  const editNoteFileInputRef = React.useRef<HTMLInputElement>(null);

  // ── Estados de edição e conclusão inline de tarefas (declarados antes de qualquer useEffect/return) ──
  const [editingDealTask, setEditingDealTask] = useState<EditingTaskData | null>(null);
  const [completingInlineActivityId, setCompletingInlineActivityId] = useState<string | null>(null);
  const [inlineCompletionNote, setInlineCompletionNote] = useState("");
  const [isSavingInlineCompletion, setIsSavingInlineCompletion] = useState(false);
  const [modalCompletionNote, setModalCompletionNote] = useState("");
  const [activityToCompleteConfirm, setActivityToCompleteConfirm] = useState<{
    id: string;
    title: string;
    type?: string;
    dueDate?: string | null;
  } | null>(null);
  const [isConfirmingActivityComplete, setIsConfirmingActivityComplete] = useState(false);

  const canEditDealNotes =
    chatContext?.sessionRole === "admin" ||
    (chatContext?.sessionPermissions?.crm?.canEditDeals ??
      chatContext?.currentGroup?.permissions?.crm?.canEditDeals ??
      true);

  useEffect(() => {
    setEditingNoteId(null);
    setEditingNoteText("");
    setEditingNoteOriginalText("");
    setIsSavingEditedNote(false);
    setIsUploadingEditNoteFile(false);
    setPinningNoteId(null);
    setCompletingInlineActivityId(null);
    setInlineCompletionNote("");
    setIsSavingInlineCompletion(false);
    setModalCompletionNote("");
  }, [dealId, isOpen]);

  const adjustEditNoteTextareaHeight = (el?: HTMLTextAreaElement | null) => {
    const target = el || editNoteTextareaRef.current;
    if (!target) return;
    target.style.height = "auto";
    target.style.height = `${Math.min(Math.max(target.scrollHeight, 120), 420)}px`;
  };

  const handleStartEditNote = (activityId: string, currentText: string) => {
    if (!requireLinkedContactBeforeMutation()) return;
    const cleanText = String(currentText || "");
    setEditingNoteId(activityId);
    setEditingNoteText(cleanText);
    setEditingNoteOriginalText(cleanText);
    setTimeout(() => {
      const el = editNoteTextareaRef.current;
      if (el) {
        adjustEditNoteTextareaHeight(el);
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 15);
  };

  const handleCancelEditNote = () => {
    if (isSavingEditedNote) return;
    setEditingNoteId(null);
    setEditingNoteText("");
    setEditingNoteOriginalText("");
  };

  const handleApplyEditNoteFormat = (format: "bold" | "italic" | "bullet" | "numbered") => {
    const el = editNoteTextareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const current = editingNoteText;
    const selected = current.slice(start, end);

    if (format === "bold" || format === "italic") {
      const marker = format === "bold" ? "**" : "*";
      const placeholder = format === "bold" ? "texto em negrito" : "texto em itálico";
      const inner = selected || placeholder;
      const next = `${current.slice(0, start)}${marker}${inner}${marker}${current.slice(end)}`;
      setEditingNoteText(next);
      setTimeout(() => {
        el.focus();
        el.setSelectionRange(start + marker.length, start + marker.length + inner.length);
        adjustEditNoteTextareaHeight(el);
      }, 0);
      return;
    }

    const lineStart = current.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const nextNewline = current.indexOf("\n", end);
    const lineEnd = nextNewline === -1 ? current.length : nextNewline;
    const block = current.slice(lineStart, lineEnd);
    const lines = block.split("\n");
    const transformed = lines
      .map((line, idx) => {
        const stripped = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "");
        return format === "bullet" ? `- ${stripped}` : `${idx + 1}. ${stripped}`;
      })
      .join("\n");
    const next = `${current.slice(0, lineStart)}${transformed}${current.slice(lineEnd)}`;
    setEditingNoteText(next);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(lineStart, lineStart + transformed.length);
      adjustEditNoteTextareaHeight(el);
    }, 0);
  };

  const handleUploadFilesIntoEditedNote = async (incoming: FileList | File[]) => {
    if (!requireLinkedContactBeforeMutation()) return;
    const activeDeal = dealRef.current || deal;
    if (!activeDeal) return;
    const MAX_SIZE = 100 * 1024 * 1024;
    const validFiles: File[] = [];
    for (let i = 0; i < incoming.length; i++) {
      const f = incoming[i];
      if (!f || f.size === 0) continue;
      if (f.size > MAX_SIZE) {
        toast.error(`O arquivo "${f.name}" excede o limite de 100MB.`);
        continue;
      }
      if (!f.name || f.name === "image.png" || f.name === "blob") {
        const ext = (f.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "");
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        validFiles.push(new File([f], `anexo-${stamp}-${i + 1}.${ext}`, { type: f.type || "image/png" }));
      } else {
        validFiles.push(f);
      }
    }
    if (validFiles.length === 0) return;

    setIsUploadingEditNoteFile(true);
    try {
      const formData = new FormData();
      for (const f of validFiles) {
        formData.append("files", f);
      }
      const uploadRes = await fetch(`/api/crm/deals/${activeDeal.id}/files`, {
        method: "POST",
        body: formData,
      });
      const uploadData = await uploadRes.json().catch(() => ({}));
      if (!uploadRes.ok) {
        throw new Error(uploadData.error || "Erro ao anexar arquivo na anotação.");
      }
      const uploadedFiles = Array.isArray(uploadData.files) ? uploadData.files : [];
      const snippets: string[] = [];
      for (const uf of uploadedFiles) {
        const cat = getFileCategory(uf.fileName || "", uf.mimeType || "");
        if (cat === "image") {
          snippets.push(`![${uf.fileName || "Imagem"}](${uf.url || uf.downloadUrl})`);
        } else {
          const sizeLabel = uf.fileSize ? ` (${formatBytes(uf.fileSize)})` : "";
          snippets.push(`[📎 ${uf.fileName || "Arquivo"}${sizeLabel}](${uf.downloadUrl || uf.url})`);
        }
      }
      if (snippets.length > 0) {
        const el = editNoteTextareaRef.current;
        const insertPos = el?.selectionStart ?? editingNoteText.length;
        const snippetBlock = snippets.join("\n");
        setEditingNoteText((prev) => {
          const before = prev.slice(0, insertPos);
          const after = prev.slice(insertPos);
          const prefix = before && !before.endsWith("\n") ? "\n" : "";
          const suffix = after && !after.startsWith("\n") ? "\n" : "";
          return `${before}${prefix}${snippetBlock}${suffix}${after}`;
        });
        setTimeout(() => adjustEditNoteTextareaHeight(), 10);
      }
      void loadDealDetail(true, true);
    } catch (err: any) {
      toast.error(err.message || "Não foi possível anexar o arquivo.");
    } finally {
      setIsUploadingEditNoteFile(false);
    }
  };

  const handleEditNotePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboard = e.clipboardData;
    if (!clipboard) return;
    const files: File[] = [];
    if (clipboard.files && clipboard.files.length > 0) {
      for (let i = 0; i < clipboard.files.length; i++) {
        const f = clipboard.files[i];
        if (f && f.size > 0) files.push(f);
      }
    } else if (clipboard.items && clipboard.items.length > 0) {
      for (let i = 0; i < clipboard.items.length; i++) {
        const item = clipboard.items[i];
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f && f.size > 0) files.push(f);
        }
      }
    }
    if (files.length > 0) {
      const plainText = clipboard.getData("text/plain") || "";
      const htmlText = clipboard.getData("text/html") || "";
      const isRichTableCopy = plainText.trim().length > 0 && htmlText.includes("<table");
      if (!isRichTableCopy) {
        e.preventDefault();
        void handleUploadFilesIntoEditedNote(files);
      }
    }
  };

  const handleSaveEditedNote = async (activityId: string) => {
    if (!requireLinkedContactBeforeMutation()) return;
    const activeDeal = dealRef.current || deal;
    if (!activeDeal || !activityId) return;
    const trimmed = editingNoteText.trim();
    if (!trimmed) {
      toast.error("O conteúdo da anotação não pode ficar vazio.");
      return;
    }
    if (trimmed === editingNoteOriginalText.trim()) {
      handleCancelEditNote();
      return;
    }

    setIsSavingEditedNote(true);
    try {
      const res = await fetch(`/api/crm/deals/${activeDeal.id}/activities/${activityId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: trimmed,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Erro ao salvar edição da anotação.");
      }

      if (data.activity) {
        setDeal((prev: any) => {
          if (!prev || !Array.isArray(prev.activities)) return prev;
          return {
            ...prev,
            activities: prev.activities.map((act: any) =>
              act.id === activityId
                ? {
                    ...act,
                    ...data.activity,
                    editHistory: Array.isArray(data.activity.editHistory)
                      ? data.activity.editHistory
                      : act.editHistory || [],
                  }
                : act
            ),
          };
        });
      }

      toast.success("Anotação editada com sucesso!");
      setEditingNoteId(null);
      setEditingNoteText("");
      setEditingNoteOriginalText("");
      void loadDealDetail(true, true);
    } catch (err: any) {
      console.error("[DealDetailModal] Erro ao editar anotação:", err);
      toast.error(err.message || "Falha ao atualizar anotação.");
    } finally {
      setIsSavingEditedNote(false);
    }
  };

  const handleTogglePinNote = async (activityId: string, currentlyPinned: boolean) => {
    if (!requireLinkedContactBeforeMutation()) return;
    const activeDeal = dealRef.current || deal;
    if (!activeDeal || !activityId || pinningNoteId) return;

    const nextPinned = !currentlyPinned;
    const optimisticPinnedAt = nextPinned ? new Date().toISOString() : null;
    const previousActivities = Array.isArray(activeDeal.activities)
      ? activeDeal.activities
      : [];

    setPinningNoteId(activityId);
    setDeal((prev: any) => {
      if (!prev || !Array.isArray(prev.activities)) return prev;
      return {
        ...prev,
        activities: prev.activities.map((act: any) =>
          act.id === activityId
            ? {
                ...act,
                isPinned: nextPinned,
                pinnedAt: optimisticPinnedAt,
                pinnedByOperatorId: nextPinned ? operatorProfile?.id || null : null,
                pinnedByOperatorName: nextPinned ? operatorProfile?.name || null : null,
              }
            : act
        ),
      };
    });

    try {
      const res = await fetch(`/api/crm/deals/${activeDeal.id}/activities/${activityId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPinned: nextPinned }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Erro ao atualizar fixação da anotação.");
      }

      if (data.activity) {
        setDeal((prev: any) => {
          if (!prev || !Array.isArray(prev.activities)) return prev;
          return {
            ...prev,
            activities: prev.activities.map((act: any) =>
              act.id === activityId
                ? {
                    ...act,
                    ...data.activity,
                    isPinned: Boolean(data.activity.isPinned),
                    pinnedAt: data.activity.pinnedAt ?? null,
                    pinnedByOperatorId: data.activity.pinnedByOperatorId ?? null,
                    pinnedByOperatorName: data.activity.pinnedByOperatorName ?? null,
                  }
                : act
            ),
          };
        });
      }

      toast.success(nextPinned ? "Anotação fixada no topo!" : "Anotação desafixada.");
    } catch (err: any) {
      console.error("[DealDetailModal] Erro ao fixar/desafixar anotação:", err);
      setDeal((prev: any) =>
        prev ? { ...prev, activities: previousActivities } : prev
      );
      toast.error(err.message || "Falha ao atualizar fixação da anotação.");
    } finally {
      setPinningNoteId(null);
    }
  };

  const renderNoteEditHistory = (editHistory?: DealNoteEditEntry[] | null) => {
    if (!Array.isArray(editHistory) || editHistory.length === 0) return null;
    return (
      <div
        data-testid="crm-note-edit-history"
        className="mt-3 pt-2 border-t border-border/50 space-y-1"
      >
        {editHistory.map((entry, idx) => (
          <div
            key={`${entry.editedAt}-${entry.operatorId || "op"}-${idx}`}
            className="flex items-center gap-1.5 text-[11px] text-muted-foreground/80 leading-snug"
          >
            <Pencil className="h-2.5 w-2.5 shrink-0 opacity-65" />
            <span>
              Editado por{" "}
              <span className="font-semibold text-foreground/90">
                {entry.operatorName || "Operador"}
              </span>{" "}
              em {formatNoteEditTimestamp(entry.editedAt)}
            </span>
          </div>
        ))}
      </div>
    );
  };

  const renderInlineNoteEditEditor = (
    activityId: string,
    editHistory?: DealNoteEditEntry[] | null
  ) => {
    const hasChanges =
      Boolean(editingNoteText.trim()) &&
      editingNoteText.trim() !== editingNoteOriginalText.trim();

    return (
      <div className="mt-3 rounded-sm border border-primary/40 bg-card p-3 space-y-2.5 shadow-xs">
        <input
          type="file"
          multiple
          ref={editNoteFileInputRef}
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void handleUploadFilesIntoEditedNote(e.target.files);
              e.target.value = "";
            }
          }}
          className="hidden"
        />

        {/* Barra de formatação compacta */}
        <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2 flex-wrap">
          <div className="flex items-center gap-1">
            <SystemTooltip content="Negrito (Ctrl+B)">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleApplyEditNoteFormat("bold")}
                className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <Bold className="h-3.5 w-3.5" />
              </button>
            </SystemTooltip>
            <SystemTooltip content="Itálico (Ctrl+I)">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleApplyEditNoteFormat("italic")}
                className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <Italic className="h-3.5 w-3.5" />
              </button>
            </SystemTooltip>
            <SystemTooltip content="Lista com marcadores">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleApplyEditNoteFormat("bullet")}
                className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </SystemTooltip>
            <SystemTooltip content="Lista numerada">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleApplyEditNoteFormat("numbered")}
                className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <ListOrdered className="h-3.5 w-3.5" />
              </button>
            </SystemTooltip>
          </div>

          <SystemTooltip content="Anexar imagem ou arquivo na anotação">
            <button
              type="button"
              onClick={() => editNoteFileInputRef.current?.click()}
              disabled={isUploadingEditNoteFile}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/30 px-2.5 py-1 text-[11px] font-semibold text-foreground hover:bg-muted hover:border-primary/40 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isUploadingEditNoteFile ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : (
                <Paperclip className="h-3.5 w-3.5 text-primary" />
              )}
              <span>{isUploadingEditNoteFile ? "Anexando..." : "Anexar arquivo"}</span>
            </button>
          </SystemTooltip>
        </div>

        <textarea
          ref={editNoteTextareaRef}
          value={editingNoteText}
          onChange={(e) => {
            setEditingNoteText(e.target.value);
            adjustEditNoteTextareaHeight(e.target);
          }}
          onPaste={handleEditNotePaste}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
              e.preventDefault();
              handleApplyEditNoteFormat("bold");
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
              e.preventDefault();
              handleApplyEditNoteFormat("italic");
            } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              if (hasChanges && !isSavingEditedNote) {
                void handleSaveEditedNote(activityId);
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              handleCancelEditNote();
            }
          }}
          placeholder="Digite o conteúdo atualizado da anotação..."
          className="w-full resize-y bg-transparent text-xs text-foreground outline-none min-h-[120px] max-h-[420px] leading-relaxed"
        />

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/40 flex-wrap">
          <span className="text-[10px] text-muted-foreground">
            Ctrl+Enter para salvar • Esc para cancelar
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancelEditNote}
              disabled={isSavingEditedNote}
              className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => handleSaveEditedNote(activityId)}
              disabled={isSavingEditedNote || !hasChanges}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-bold text-primary-foreground shadow-xs hover:opacity-90 transition-opacity disabled:opacity-50 cursor-pointer"
            >
              {isSavingEditedNote && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Salvar edição</span>
            </button>
          </div>
        </div>

        {renderNoteEditHistory(editHistory)}
      </div>
    );
  };

  // Lista de funis para troca rápida pelo cabeçalho (inclui funis de destino sem visualização quando permitido)
  const [availablePipelines, setAvailablePipelines] = useState<
    Array<{ id: string; name: string; mode?: string | null; isVisible?: boolean; stages?: any[]; allStages?: any[] }>
  >(() => getCachedTransferPipelinesSync() || getCachedPipelinesSync() || []);

  // Modalidade de Serviço / Pós-Venda derivada do funil atual
  const pipelineMode = normalizePipelineMode(deal?.pipeline?.mode);
  const isServiceMode = pipelineMode === "service";
  const serviceConfig = React.useMemo(
    () => normalizeServiceConfig(deal?.pipeline?.serviceConfig),
    [deal?.pipeline?.serviceConfig],
  );
  const servicePriorityMeta = isServiceMode ? getServicePriorityMeta(deal?.servicePriority) : null;
  const serviceSlaSnapshot = React.useMemo(
    () => (isServiceMode && deal ? computeServiceSlaSnapshot(deal) : null),
    [isServiceMode, deal],
  );
  const commercialTargetPipelines = React.useMemo(() => {
    const list = availablePipelines.filter(
      (p) => normalizePipelineMode(p.mode) !== "service" && p.id !== deal?.pipelineId,
    );
    const preferred = new Set(serviceConfig.conversionTargetPipelineIds || []);
    return [...list].sort((a, b) => {
      const aPref = preferred.has(a.id) ? 0 : 1;
      const bPref = preferred.has(b.id) ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
      return a.name.localeCompare(b.name, "pt-BR");
    });
  }, [availablePipelines, deal?.pipelineId, serviceConfig.conversionTargetPipelineIds]);

  const handleOpenConvertModal = () => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    const firstTarget = commercialTargetPipelines[0];
    const firstStages = [...(firstTarget?.stages || firstTarget?.allStages || [])].sort(
      (a: any, b: any) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0),
    );
    setConvertTargetPipelineId(firstTarget?.id || "");
    setConvertTargetStageId(firstStages[0]?.id || "");
    setConvertTitle(
      `Oportunidade comercial - ${deal.account?.name || deal.title || "Cliente"}`,
    );
    setConvertOperatorId("__none__");
    setConvertNote("");
    setIsConvertModalOpen(true);
  };

  const handleSubmitConvertToCommercial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deal || !convertTargetPipelineId) return;
    setConvertingToCommercial(true);
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/convert-to-commercial`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetPipelineId: convertTargetPipelineId,
          targetStageId: convertTargetStageId || undefined,
          title: convertTitle.trim() || undefined,
          operatorId: convertOperatorId === "__none__" ? null : convertOperatorId,
          note: convertNote.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Não foi possível gerar a oportunidade comercial.");
      }
      setIsConvertModalOpen(false);
      toast.success("Oportunidade comercial criada e vinculada ao chamado!", {
        action: data.deal?.id
          ? {
              label: "Abrir",
              onClick: () => handleOpenRelatedDeal(data.deal.id),
            }
          : undefined,
      });
      await loadDealDetail(true, true);
      onDealUpdated();
    } catch (err: any) {
      toast.error(err?.message || "Erro ao gerar oportunidade comercial.");
    } finally {
      setConvertingToCommercial(false);
    }
  };

  // Estado para modal de transferência para etapa/funil sem visibilidade
  const [pendingHiddenTransfer, setPendingHiddenTransfer] = useState<{
    stageId?: string;
    stageName: string;
    pipelineId?: string;
    pipelineName?: string;
    requiresReassignment: boolean;
    currentOperatorId: string | null;
  } | null>(null);
  const [savingHiddenTransfer, setSavingHiddenTransfer] = useState(false);

  // Estado para modal de motivo obrigatório ao transferir responsável do card (R5)
  const [pendingOwnerTransfer, setPendingOwnerTransfer] = useState<{
    targetOperatorId: string | null;
    fromOperatorName: string;
    toOperatorName: string;
  } | null>(null);
  const [savingOwnerTransfer, setSavingOwnerTransfer] = useState(false);

  const loadPipelines = async () => {
    try {
      const pipelines = await fetchTransferPipelinesCached();
      setAvailablePipelines(pipelines);
    } catch (err: any) {
      console.warn("[DealDetailModal] Falha ao carregar funis:", err);
    }
  };

  const handleSwitchPipeline = async (targetPipelineId: string) => {
    if (!deal || targetPipelineId === deal.pipelineId) return;
    if (!requireLinkedContactBeforeMutation()) return;
    const targetPipe = availablePipelines.find((p) => p.id === targetPipelineId);
    const allTargetStages = targetPipe?.allStages || targetPipe?.stages || [];
    const firstStage = [...allTargetStages].sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))[0];
    const isHiddenTarget = Boolean(
      targetPipe?.isVisible === false || (firstStage && firstStage.isVisible === false),
    );
    if (isHiddenTarget) {
      const myOpId = operatorProfile?.id || chatContext?.currentOperatorId || null;
      const dealOwnerId = deal.operatorId || deal.ownerId || null;
      const requiresReassignment = Boolean(!dealOwnerId || (myOpId && dealOwnerId === myOpId));
      setPendingHiddenTransfer({
        pipelineId: targetPipelineId,
        pipelineName: targetPipe?.name || "Funil de destino",
        stageId: firstStage?.id,
        stageName: firstStage?.name || targetPipe?.name || "Etapa inicial",
        requiresReassignment,
        currentOperatorId: myOpId || dealOwnerId,
      });
      return;
    }
    try {
      await updateDeal({ pipelineId: targetPipelineId });
      toast.success("Funil alterado com sucesso!");
      loadDealDetail();
    } catch (e: any) {
      toast.error(e.message || "Erro ao alterar funil.");
    }
  };

  const [reschedulingActivityId, setReschedulingActivityId] = useState<string | null>(null);
  const [rescheduleDueDate, setRescheduleDueDate] = useState("");
  const [reschedulingLoading, setReschedulingLoading] = useState(false);

  // Ficha detalhada do cliente
  const [isAccountDetailOpen, setIsAccountDetailOpen] = useState(false);

  // Gestão de Participantes
  const [showAddParticipant, setShowAddParticipant] = useState(false);
  const [participantContactId, setParticipantContactId] = useState("");
  const [participantRole, setParticipantRole] = useState("buyer");
  const [submittingParticipant, setSubmittingParticipant] = useState(false);

  const handleAddParticipant = async () => {
    if (!dealId || !participantContactId.trim()) return;
    setSubmittingParticipant(true);
    try {
      const res = await fetch(`/api/crm/deals/${dealId}/contacts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: participantContactId.trim(),
          role: participantRole,
          isPrimary: !deal?.contacts || deal.contacts.length === 0,
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Erro ao adicionar participante.");
      }
      toast.success("Participante adicionado com sucesso!");
      setShowAddParticipant(false);
      setParticipantContactId("");
      loadDealDetail();
    } catch (e: any) {
      toast.error(e.message || "Erro ao vincular participante.");
    } finally {
      setSubmittingParticipant(false);
    }
  };

  const handleRemoveParticipant = async (contactId: string) => {
    if (!dealId) return;
    if ((deal?.contacts?.length || 0) <= 1) {
      toast.error("Não é possível desvincular o único contato desta negociação. Vincule outro contato antes de remover este.");
      return;
    }
    if (!confirm("Deseja remover este participante da negociação?")) return;
    try {
      const res = await fetch(`/api/crm/deals/${dealId}/contacts?contactId=${contactId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Erro ao remover participante.");
      }
      toast.success("Participante removido da negociação.");
      loadDealDetail();
    } catch (e: any) {
      toast.error(e.message || "Erro ao remover participante.");
    }
  };

  const handleSetPrimaryParticipant = async (contactId: string) => {
    if (!dealId) return;
    try {
      const res = await fetch(`/api/crm/deals/${dealId}/contacts`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactId, isPrimary: true }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Erro ao definir participante principal.");
      }
      toast.success("Contato principal definido.");
      loadDealDetail();
    } catch (e: any) {
      toast.error(e.message || "Erro ao atualizar participante.");
    }
  };

  // Carrega detalhes do Deal (com cache em memória e suporte a prefetch)
  const loadDealDetail = async (bypassCache = true, silent = false) => {
    if (!dealId) return;
    if (bypassCache) {
      invalidateDealCache(dealId);
    }
    if (!silent && !deal) {
      setLoading(true);
    }
    setLoadError(null);
    try {
      const data = await fetchDealDetailWithCache(dealId);
      setDeal(data.deal);
      setEditTitle(data.deal.title);
      setEditValue(data.deal.value ? String(data.deal.value) : "");
    } catch (err: any) {
      console.error("[DealDetailModal] Erro ao carregar deal:", err);
      setLoadError(err.message || "Erro ao carregar detalhes.");
      toast.error(err.message || "Erro ao carregar detalhes.");
    } finally {
      setLoading(false);
    }
  };

  // Carrega Catálogo de Produtos
  const loadCatalog = async () => {
    setLoadingCatalog(true);
    try {
      const res = await fetch("/api/crm/products?isActive=true");
      if (res.ok) {
        const data = await res.json();
        setCatalogProducts(data.products || []);
      }
    } catch (err: any) {
      console.warn("[DealDetailModal] Falha ao carregar catálogo:", err.message);
    } finally {
      setLoadingCatalog(false);
    }
  };

  useEffect(() => {
    if (isOpen && dealId) {
      loadDealDetail(false, false);
      loadPipelines();
    } else {
      setDeal(null);
      setShowWinPrompt(false);
      setShowLossPrompt(false);
      setIsWhisperModalOpen(false);
    }
  }, [isOpen, dealId]);

  useEffect(() => {
    if (isOpen && (activeTab === "products" || activeTab === "freight")) void loadCatalog();
  }, [isOpen, activeTab]);

  // Manipulação de Produto do Catálogo
  const handleSelectCatalogItem = (productId: string) => {
    setSelectedCatalogId(productId);
    if (!productId) return;
    const prod = catalogProducts.find((p) => p.id === productId);
    if (prod) {
      setNewProductName(prod.name);
      setNewProductUnitPrice(String(prod.unitPrice));
    }
  };

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deal || !newProductName.trim() || !newProductUnitPrice) return;
    if (!requireLinkedContactBeforeMutation()) return;

    setAddingProduct(true);
    try {
      const parsedQty = parseFloat(String(newProductQty || "1").replace(",", ".")) || 1;
      const parsedUnitPrice = parseFloat(String(newProductUnitPrice || "0").replace(",", ".")) || 0;
      const parsedDiscountVal = parseFloat(String(newProductDiscount || "0").replace(",", ".")) || 0;

      const res = await fetch(`/api/crm/deals/${deal.id}/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: selectedCatalogId || null,
          name: newProductName.trim(),
          quantity: parsedQty,
          unitPrice: parsedUnitPrice,
          discountPercent: newProductDiscountMode === "percent" ? parsedDiscountVal : 0,
          discountAmount: newProductDiscountMode === "amount" && parsedDiscountVal > 0 ? parsedDiscountVal : undefined,
          notes: newProductNotes.trim() || null,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Erro ao adicionar produto.");
      }

      toast.success("Produto adicionado e valor da negociação recalculado!");
      setSelectedCatalogId("");
      setNewProductName("");
      setNewProductQty("1");
      setNewProductUnitPrice("");
      setNewProductDiscount("");
      setNewProductNotes("");
      await loadDealDetail();
      if (onDealUpdated && deal) {
        onDealUpdated({ ...deal, value: editValue });
      }
    } catch (err: any) {
      toast.error(err.message || "Erro ao adicionar produto.");
    } finally {
      setAddingProduct(false);
    }
  };

  const handleOpenItemDiscount = (item: any) => {
    setEditingDiscountItemId(item.id);
    setItemDiscountMode("percent");
    const pct = parseFloat(String(item.discountPercent || "0")) || 0;
    setItemDiscountInput(pct > 0 ? String(pct) : "");
  };

  const handleSaveItemDiscount = async (item: any, overridePercent?: number) => {
    if (!deal) return;
    setSavingItemDiscount(true);
    try {
      const rawGross =
        (parseFloat(String(item.quantity || "1")) || 1) *
        (parseFloat(String(item.unitPrice || "0")) || 0);
      const val =
        overridePercent !== undefined
          ? overridePercent
          : parseFloat(String(itemDiscountInput || "0").replace(",", ".")) || 0;

      const payload: Record<string, any> = {
        dealProductId: item.id,
      };

      if (overridePercent !== undefined || itemDiscountMode === "percent") {
        payload.discountPercent = Math.min(100, Math.max(0, val));
      } else if (itemDiscountMode === "amount") {
        payload.discountAmount = Math.min(rawGross, Math.max(0, val));
      } else if (itemDiscountMode === "final") {
        const finalPrice = Math.min(rawGross, Math.max(0, val));
        payload.discountAmount = Math.max(0, rawGross - finalPrice);
      }

      const res = await fetch(`/api/crm/deals/${deal.id}/products`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Erro ao aplicar desconto.");
      }

      toast.success(
        overridePercent === 0
          ? "Desconto removido do item."
          : "Desconto aplicado e valor da negociação recalculado!",
      );
      setEditingDiscountItemId(null);
      await loadDealDetail();
    } catch (err: any) {
      toast.error(err.message || "Falha ao aplicar desconto.");
    } finally {
      setSavingItemDiscount(false);
    }
  };

  const handleApplyGlobalDiscount = async (overridePercent?: number) => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    setSavingGlobalDiscount(true);
    try {
      const val =
        overridePercent !== undefined
          ? overridePercent
          : parseFloat(String(globalDiscountInput || "0").replace(",", ".")) || 0;

      const payload: Record<string, any> = {
        applyToAll: true,
      };
      if (overridePercent !== undefined || globalDiscountMode === "percent") {
        payload.discountPercent = Math.min(100, Math.max(0, val));
      } else {
        payload.discountAmount = Math.max(0, val);
      }

      const res = await fetch(`/api/crm/deals/${deal.id}/products`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Erro ao aplicar desconto geral.");
      }

      toast.success(
        overridePercent === 0
          ? "Descontos removidos de todos os itens."
          : "Desconto geral aplicado à negociação!",
      );
      setGlobalDiscountOpen(false);
      setGlobalDiscountInput("");
      await loadDealDetail();
    } catch (err: any) {
      toast.error(err.message || "Falha ao aplicar desconto geral.");
    } finally {
      setSavingGlobalDiscount(false);
    }
  };

  const handleRemoveProduct = async (dealProductId: string) => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/products?dealProductId=${dealProductId}`, {
        method: "DELETE",
      });

      if (!res.ok) {
        throw new Error("Erro ao remover produto.");
      }

      toast.success("Produto removido e valor recalculado!");
      await loadDealDetail();
    } catch (err: any) {
      toast.error(err.message || "Falha ao remover produto.");
    }
  };

  const handleGenerateProposal = async () => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    setGeneratingProposal(true);
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/proposals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: proposalTitle.trim() || undefined,
          paymentTerms: proposalPaymentTerms.trim() || undefined,
          deliveryTerms: proposalDeliveryTerms.trim() || undefined,
          validityDays: proposalValidityDays,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Erro ao gerar proposta.");
      }

      const data = await res.json();
      toast.success(`Proposta ${data.proposal.proposalNumber} gerada com sucesso!`);
      setShowProposalModal(false);
      await loadDealDetail();
    } catch (err: any) {
      toast.error(err.message || "Erro ao emitir proposta.");
    } finally {
      setGeneratingProposal(false);
    }
  };

  const handleUpdateProposalStatus = async (proposalId: string, status: string) => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/proposals`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposalId, status }),
      });

      if (!res.ok) throw new Error("Erro ao atualizar status da proposta.");
      toast.success(`Status da proposta atualizado para ${status}!`);
      await loadDealDetail();
    } catch (err: any) {
      toast.error(err.message || "Erro ao alterar status.");
    }
  };

  const handleCopyProposalText = async (prop: any) => {
    try {
      const itemsList = Array.isArray(prop.items)
        ? prop.items
            .map(
              (it: any) =>
                `• *${it.name}*\n  Qtd: ${it.quantity} | Preço: R$ ${parseFloat(it.unitPrice).toFixed(2)}${
                  parseFloat(it.discountPercent) > 0 ? ` (Desc: ${it.discountPercent}%)` : ""
                } = R$ ${parseFloat(it.totalPrice).toFixed(2)}`
            )
            .join("\n")
        : "";

      const text = `*PROPOSTA COMERCIAL: ${prop.proposalNumber}*\n` +
        `*Cliente / Negócio:* ${deal.title}\n` +
        `*Data:* ${new Date(prop.createdAt).toLocaleDateString("pt-BR")}\n\n` +
        `*ITENS / ESPECIFICAÇÕES:*\n${itemsList || "• Conforme alinhamento comercial"}\n\n` +
        `*Subtotal:* R$ ${parseFloat(prop.subtotal).toFixed(2)}\n` +
        `${parseFloat(prop.discount) > 0 ? `*Desconto Concedido:* R$ ${parseFloat(prop.discount).toFixed(2)}\n` : ""}` +
        `*VALOR TOTAL:* R$ ${parseFloat(prop.total).toFixed(2)}\n\n` +
        `*Condições de Pagamento:* ${prop.paymentTerms || "À vista / Boleto bancário"}\n` +
        `*Prazo & Frete:* ${prop.deliveryTerms || "FOB - Retirada na fábrica ou frete a combinar"}\n` +
        `*Validade:* ${prop.validityDays || 15} dias`;

      await navigator.clipboard.writeText(text);
      if (prop.status === "draft") {
        await handleUpdateProposalStatus(prop.id, "copied");
      } else {
        toast.success("Texto copiado para a área de transferência! Envio deve ser confirmado explicitamente.");
      }
    } catch (err: any) {
      toast.error("Não foi possível copiar para a área de transferência.");
    }
  };

  // Priorização IA (consulta ficha + conversa vinculada completa)
  const handleCalculateAiPriority = async () => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    try {
      setCalculatingPriority(true);
      const res = await fetch(`/api/crm/deals/${deal.id}/ai-priority`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Erro ao calcular prioridade comercial.");
      invalidateDealCache(deal.id);
      setDeal((prev: any) =>
        prev
          ? {
              ...prev,
              aiPriorityScore: data.priority.score,
              aiPriorityLevel: data.priority.level,
              aiPriorityReason: data.priority.reason,
              aiPriorityUpdatedAt: data.priority.updatedAt,
            }
          : prev
      );
      toast.success(
        `Avaliação concluída: ${data.priority.score} pts (${data.priority.level})`,
        {
          description: data.priority.reason
            ? String(data.priority.reason).replace(/^\[(IA Vertex|Critério Comercial Heurístico)\]:?\s*/i, "")
            : undefined,
          duration: 6000,
        }
      );
      await loadDealDetail(true, true);
      if (onDealUpdated && deal) {
        onDealUpdated({
          ...deal,
          aiPriorityScore: data.priority.score,
          aiPriorityLevel: data.priority.level,
          aiPriorityReason: data.priority.reason,
        });
      }
    } catch (err: any) {
      toast.error(err.message || "Falha na avaliação de IA.");
    } finally {
      setCalculatingPriority(false);
    }
  };

  // Upload Direto de Arquivos da Máquina (até 100MB)
  const handleFilesUpload = async (fileList: FileList | File[]) => {
    if (!deal || !fileList || fileList.length === 0) return;
    if (!requireLinkedContactBeforeMutation()) return;
    const MAX_SIZE = 100 * 1024 * 1024; // 100MB
    const validFiles: File[] = [];

    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (file.size > MAX_SIZE) {
        toast.error(`O arquivo "${file.name}" excede o limite de 100MB (${(file.size / (1024 * 1024)).toFixed(1)} MB).`);
        continue;
      }
      validFiles.push(file);
    }

    if (validFiles.length === 0) return;

    try {
      setUploadingFile(true);
      setUploadingFilesCount(validFiles.length);

      const formData = new FormData();
      for (const file of validFiles) {
        formData.append("files", file);
      }

      const res = await fetch(`/api/crm/deals/${deal.id}/files`, {
        method: "POST",
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Erro ao fazer upload dos arquivos.");

      toast.success(
        validFiles.length === 1
          ? `Arquivo "${validFiles[0].name}" anexado com sucesso!`
          : `${validFiles.length} arquivos anexados com sucesso!`
      );
      await loadDealDetail();
    } catch (err: any) {
      toast.error(err.message || "Erro ao anexar arquivo(s).");
    } finally {
      setUploadingFile(false);
      setUploadingFilesCount(0);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  // Exclusão de Arquivo
  const handleDeleteFile = async (fileId: string) => {
    if (!deal) return;
    if (deletingFileIds.includes(fileId)) return;
    if (!requireLinkedContactBeforeMutation()) return;
    setDeletingFileIds((prev) => (prev.includes(fileId) ? prev : [...prev, fileId]));
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/files`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 404) {
        throw new Error(data.error || "Erro ao excluir arquivo.");
      }
      toast.success("Arquivo removido.");
      if (previewFile?.id === fileId) {
        setIsPreviewOpen(false);
        setPreviewFile(null);
      }
      await loadDealDetail();
    } catch (err: any) {
      toast.error(err.message || "Erro ao excluir arquivo.");
    } finally {
      setDeletingFileIds((prev) => prev.filter((id) => id !== fileId));
    }
  };

  // Salvar Questionário
  const handleSaveQuestionnaire = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    const answers = [
      { question: "Volume mensal estimado de demanda", answer: questVolume || "Não informado" },
      { question: "Aplicação e especificação técnica do produto", answer: questApplication || "Padrão" },
      { question: "Cliente já testou ou aprovou amostras físicas?", answer: questHasSample },
      { question: "Previsão estimada de fechamento comercial", answer: questForecast || "Imediato" },
    ];
    try {
      setSavingQuest(true);
      const res = await fetch(`/api/crm/deals/${deal.id}/questionnaires`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          formTitle: questTitle.trim(),
          version: (deal.questionnaires?.length || 0) + 1,
          answers,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Erro ao salvar questionário.");
      toast.success("Questionário de qualificação salvo!");
      setQuestVolume("");
      setQuestApplication("");
      setQuestForecast("");
      await loadDealDetail();
    } catch (err: any) {
      toast.error(err.message || "Erro ao salvar questionário.");
    } finally {
      setSavingQuest(false);
    }
  };

  // Atualização com concorrência otimista (com 1 retry automático seguro se a mudança concorrente foi em outros campos)
  const updateDeal = async (
    patch: Record<string, any>,
    options?: { silent?: boolean; skipVersionCheck?: boolean; _retriedOnConflict?: boolean }
  ): Promise<boolean> => {
    const activeDeal = dealRef.current || deal;
    if (!activeDeal) return false;
    if (!requireLinkedContactBeforeMutation()) return false;
    try {
      const payload: Record<string, any> = { ...patch };
      if (!options?.skipVersionCheck && activeDeal.version !== undefined) {
        payload.expectedVersion = activeDeal.version;
      }
      const res = await fetch(`/api/crm/deals/${activeDeal.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.status === 409) {
        const errData = await res.json().catch(() => ({}));
        if (errData?.code === "CONTACT_REQUIRED") {
          toast.error(errData.error || "Esta negociação não possui contato vinculado. Vincule um contato antes de alterá-la.");
          setEditingContactIdForDrawer(null);
          setIsAddContactDrawerOpen(true);
          return false;
        }
        if (!options?._retriedOnConflict) {
          try {
            const freshRes = await fetch(`/api/crm/deals/${activeDeal.id}`);
            if (freshRes.ok) {
              const freshData = await freshRes.json().catch(() => null);
              const freshDeal = freshData?.deal;
              if (freshDeal && freshDeal.version !== undefined && freshDeal.version !== activeDeal.version) {
                const patchedKeys = Object.keys(patch).filter((k) => k !== "expectedVersion");
                const hasSameFieldConflict = patchedKeys.some(
                  (key) => JSON.stringify(freshDeal[key] ?? null) !== JSON.stringify(activeDeal[key] ?? null),
                );
                setDeal((prev: any) => ({ ...prev, ...freshDeal }));
                dealRef.current = { ...(dealRef.current || {}), ...freshDeal };
                if (!hasSameFieldConflict) {
                  return await updateDeal(patch, { ...options, _retriedOnConflict: true });
                }
              }
            }
          } catch {}
        }
        toast.error("Esta negociação foi alterada por outro operador. Os dados foram atualizados.");
        loadDealDetail();
        return false;
      }

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Erro ao atualizar negociação.");
      }

      const data = await res.json();
      invalidateDealCache(activeDeal.id);
      setDeal((prev: any) => ({ ...prev, ...data.deal }));
      dealRef.current = { ...(dealRef.current || {}), ...data.deal };
      onDealUpdated(data.deal);
      if (!options?.silent) {
        toast.success("Negociação atualizada com sucesso.");
      }
      await loadDealDetail(true, true);
      return true;
    } catch (err: any) {
      console.error("[DealDetailModal] Erro no patch:", err);
      toast.error(err.message || "Falha ao salvar alteração.");
      return false;
    }
  };

  const handleDealCustomFieldsChange = (nextDraft: Record<string, any>) => {
    if (!requireLinkedContactBeforeMutation()) return;
    setCustomFieldDraft(nextDraft);
    latestDealCustomFieldsDraftRef.current = nextDraft;
    setSavedDealCustomFields(false);
    if (dealCustomFieldsTimerRef.current) {
      clearTimeout(dealCustomFieldsTimerRef.current);
    }
    dealCustomFieldsTimerRef.current = setTimeout(async () => {
      dealCustomFieldsTimerRef.current = null;
      const activeDeal = dealRef.current || deal;
      if (!activeDeal) return;
      const latestDraft = latestDealCustomFieldsDraftRef.current;
      const diff = changedCustomFieldValues(savedDealCustomFieldsRef.current, latestDraft);
      if (Object.keys(diff).length === 0) return;
      setSavingDealCustomFields(true);
      const ok = await updateDeal({ customFields: diff }, { silent: true, skipVersionCheck: true });
      setSavingDealCustomFields(false);
      if (ok) {
        savedDealCustomFieldsRef.current = { ...savedDealCustomFieldsRef.current, ...diff };
        setSavedDealCustomFields(true);
        setTimeout(() => setSavedDealCustomFields(false), 2000);
      }
    }, 500);
  };

  // Salvar título
  const handleSaveTitle = async () => {
    if (!editTitle.trim() || editTitle === deal.title) {
      setIsEditingTitle(false);
      return;
    }
    await updateDeal({ title: editTitle.trim() });
    setIsEditingTitle(false);
  };

  // Salvar valor
  const handleSaveValue = async () => {
    if (!editValue || editValue.trim() === "") {
      await updateDeal({ value: null });
    } else {
      const num = parseFloat(editValue.replace(/\./g, "").replace(",", "."));
      if (isNaN(num)) {
        toast.error("Valor numérico inválido.");
        return;
      }
      await updateDeal({ value: num });
    }
    setIsEditingValue(false);
  };

  // Mudar etapa
  const handleStageChange = async (newStageId: string) => {
    if (newStageId === deal.stageId) return;
    if (!requireLinkedContactBeforeMutation()) return;
    const allPipeStages = deal?.pipeline?.allStages || deal?.pipeline?.stages || [];
    const targetStage = allPipeStages.find((s: any) => s.id === newStageId);
    if (targetStage && targetStage.isVisible === false) {
      const myOpId = operatorProfile?.id || chatContext?.currentOperatorId || null;
      const dealOwnerId = deal.operatorId || deal.ownerId || null;
      const requiresReassignment = Boolean(!dealOwnerId || (myOpId && dealOwnerId === myOpId));
      setPendingHiddenTransfer({
        stageId: newStageId,
        stageName: targetStage.name || "Etapa de destino",
        pipelineId: deal.pipelineId || deal.pipeline?.id,
        pipelineName: deal.pipeline?.name,
        requiresReassignment,
        currentOperatorId: myOpId || dealOwnerId,
      });
      return;
    }
    if (targetStage?.isLossStage) {
      setShowWinPrompt(false);
      setShowPausePrompt(false);
      setPendingWinStage(null);
      setLossReason("");
      setPendingLossStage({ id: targetStage.id, name: targetStage.name || (isServiceMode ? "Cancelamento" : "Etapa de perda") });
      setShowLossPrompt(true);
      return;
    }
    if (isServiceMode && targetStage?.isWinStage && deal.status !== "won") {
      setShowLossPrompt(false);
      setShowPausePrompt(false);
      setPendingLossStage(null);
      setResolutionOutcome(deal.resolutionOutcome || "");
      setIsRetentionSaved(Boolean(deal.isRetentionSaved));
      setPendingWinStage({ id: targetStage.id, name: targetStage.name || "Finalizados" });
      setShowWinPrompt(true);
      return;
    }
    const ok = await updateDeal({ stageId: newStageId });
    if (ok && targetStage?.isWinStage && deal.status !== "won") {
      if (isServiceMode) {
        toast.success("Chamado finalizado com sucesso!");
      } else {
        setCelebrationData({
          dealTitle: deal.title,
          value: deal.value,
          sellerName: (deal.operatorId && operatorsMap.get(deal.operatorId)) || null,
          accountName: deal.account?.name || null,
        });
      }
    }
  };

  const handleConfirmHiddenTransfer = async ({
    newOperatorId,
    transferReasonCode,
    transferReasonText,
  }: {
    newOperatorId?: string;
    transferReasonCode?: ManualTransferReasonCode;
    transferReasonText?: string;
  }) => {
    if (!deal || !pendingHiddenTransfer) return;
    setSavingHiddenTransfer(true);
    try {
      const payload: Record<string, any> = {
        expectedVersion: deal.version,
      };
      if (pendingHiddenTransfer.pipelineId) payload.pipelineId = pendingHiddenTransfer.pipelineId;
      if (pendingHiddenTransfer.stageId) payload.stageId = pendingHiddenTransfer.stageId;
      if (newOperatorId) payload.operatorId = newOperatorId;
      if (transferReasonCode) payload.transferReasonCode = transferReasonCode;
      if (transferReasonText) payload.transferReasonText = transferReasonText;

      const res = await fetch(`/api/crm/deals/${deal.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      let effectiveRes = res;
      if (res.status === 409) {
        const freshRes = await fetch(`/api/crm/deals/${deal.id}`).catch(() => null);
        if (freshRes?.ok) {
          const freshData = await freshRes.json().catch(() => null);
          if (freshData?.deal?.version !== undefined) {
            effectiveRes = await fetch(`/api/crm/deals/${deal.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ...payload, expectedVersion: freshData.deal.version }),
            });
          }
        }
      }
      const data = await effectiveRes.json().catch(() => ({}));
      if (!effectiveRes.ok) {
        throw new Error(data.error || "Não foi possível transferir a negociação.");
      }

      invalidateDealCache(deal.id);
      setPendingHiddenTransfer(null);
      toast.success("Negociação transferida com sucesso!");
      onDealUpdated(data.deal);
      onClose();
    } catch (err: any) {
      toast.error(err.message || "Falha ao transferir negociação.");
    } finally {
      setSavingHiddenTransfer(false);
    }
  };

  // Marcar como Ganho (Comercial) ou Finalizado (Pós-Venda / Suporte)
  const handleConfirmWin = async () => {
    if (isServiceMode) {
      const trimmedOutcome = resolutionOutcome.trim();
      if (serviceConfig.requireResolutionOutcome && !trimmedOutcome) {
        toast.error("Selecione o desfecho da resolução antes de finalizar o chamado.");
        return;
      }
      const ok = await updateDeal(
        {
          status: "won",
          resolutionOutcome: trimmedOutcome || undefined,
          isRetentionSaved: isRetentionSaved || isRetentionOutcome(trimmedOutcome),
          pausedReason: null,
          closedAt: new Date().toISOString(),
          ...(pendingWinStage ? { stageId: pendingWinStage.id } : {}),
        },
        { silent: true },
      );
      if (ok) {
        setShowWinPrompt(false);
        setPendingWinStage(null);
        toast.success("Chamado finalizado com sucesso!");
      }
      return;
    }

    const ok = await updateDeal({
      status: "won",
      winReason: winReason.trim() || undefined,
      pausedReason: null,
      closedAt: new Date().toISOString(),
    });
    setShowWinPrompt(false);
    if (ok) {
      setCelebrationData({
        dealTitle: deal.title,
        value: deal.value,
        sellerName: (deal.operatorId && operatorsMap.get(deal.operatorId)) || null,
        accountName: deal.account?.name || null,
      });
    }
  };

  // Marcar como Perdido (Comercial) ou Cancelado (Pós-Venda / Suporte)
  const handleConfirmLoss = async () => {
    const trimmedReason = lossReason.trim();
    if (!trimmedReason) {
      toast.error(
        isServiceMode
          ? "Selecione o motivo do cancelamento antes de confirmar."
          : "Selecione o motivo de perda antes de marcar a negociação como perdida.",
      );
      return;
    }
    const ok = await updateDeal({
      status: "lost",
      lossReason: trimmedReason,
      pausedReason: null,
      closedAt: new Date().toISOString(),
      ...(pendingLossStage ? { stageId: pendingLossStage.id } : {}),
    });
    if (ok) {
      setShowLossPrompt(false);
      setLossReason("");
      setPendingLossStage(null);
    }
  };

  // Confirmar Pausa da Negociação
  const handleConfirmPause = async () => {
    await updateDeal({
      status: "paused",
      pausedReason: pauseReason.trim() || undefined,
    });
    setShowPausePrompt(false);
  };

  // Reabrir ou retomar negociação
  const handleReopen = async () => {
    await updateDeal({
      status: "open",
      winReason: null,
      lossReason: null,
      pausedReason: null,
      closedAt: null,
    });
  };

  // Desvincular conversa do negócio
  const handleUnlinkConversation = async (conversationId: string) => {
    if (!dealId || !confirm("Deseja realmente desvincular este atendimento da negociação?")) return;
    try {
      const res = await fetch(`/api/crm/deals/${dealId}/conversations?conversationId=${conversationId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Erro ao desvincular conversa.");
      toast.success("Atendimento desvinculado com sucesso.");
      await loadDealDetail();
      if (onDealUpdated && deal) onDealUpdated(deal);
    } catch (e: any) {
      toast.error(e.message || "Falha ao desvincular.");
    }
  };

  // Buscar conversas para vincular
  const handleSearchConversations = async () => {
    setSearchingConvs(true);
    try {
      const params = new URLSearchParams();
      if (searchConvQuery.trim()) {
        params.set("search", searchConvQuery.trim());
      }
      params.set("limit", "15");
      const res = await fetch(`/api/chats?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        const linkedConvIds = new Set((deal?.conversations || []).map((c: any) => c.conversationId || c.id));
        const list = data.chats || data.conversations || [];
        setAvailableConvs(list.filter((c: any) => !linkedConvIds.has(c.id)));
      }
    } catch (e: any) {
      console.error("[DealDetailModal] Erro ao buscar chats:", e);
    } finally {
      setSearchingConvs(false);
    }
  };

  // Vincular conversa
  const handleLinkConversation = async (convId: string) => {
    if (!dealId || !convId) return;
    try {
      const res = await fetch(`/api/crm/deals/${dealId}/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: convId, origin: "crm" }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao vincular atendimento.");
      }
      toast.success("Atendimento vinculado com sucesso!");
      setShowLinkConvModal(false);
      setSearchConvQuery("");
      await loadDealDetail();
      if (onDealUpdated && deal) onDealUpdated(deal);
    } catch (e: any) {
      toast.error(e.message || "Falha ao vincular atendimento.");
    }
  };

  // Criar nova atividade / nota
  const handleCreateActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireLinkedContactBeforeMutation()) return;
    if (!newActivityTitle.trim()) {
      toast.error("Informe o assunto da atividade.");
      return;
    }

    setSubmittingActivity(true);
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/activities`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: newActivityType,
          title: newActivityTitle.trim(),
          description: newActivityDesc.trim() || undefined,
          dueDate: newActivityDueDate || undefined,
        }),
      });

      if (!res.ok) {
        throw new Error("Erro ao criar atividade.");
      }

      toast.success(newActivityType === "note" ? "Nota adicionada!" : "Tarefa agendada!");
      setNewActivityTitle("");
      setNewActivityDesc("");
      setNewActivityDueDate("");
      loadDealDetail();
    } catch (err: any) {
      console.error("[DealDetailModal] Erro ao criar atividade:", err);
      toast.error(err.message || "Falha ao registrar atividade.");
    } finally {
      setSubmittingActivity(false);
    }
  };

  const handleOpenEditDealActivity = (act: any) => {
    if (!deal || !act) return;
    if (!requireLinkedContactBeforeMutation()) return;
    if (act.status === "completed" || act.status === "done") {
      toast.info("Tarefas concluídas não podem ser editadas.");
      return;
    }
    setEditingDealTask({
      id: act.id,
      name: act.title || "Tarefa",
      type: act.type || "task",
      dueDate: act.dueDate || null,
      description: act.description || null,
      assignedOperatorId: act.assignedToOperatorId || act.operatorId || deal.operatorId || null,
      assignedOperatorIds:
        Array.isArray(act.assignedToOperatorIds) && act.assignedToOperatorIds.length > 0
          ? act.assignedToOperatorIds
          : act.assignedToOperatorId
          ? [act.assignedToOperatorId]
          : undefined,
      dealId: deal.id,
      dealTitle: deal.title,
      accountName: deal.account?.name || null,
    });
    setIsCreateTaskModalOpen(true);
  };

  // Alternar gaveta inline de conclusão com anotação/observação opcional no DIV da tarefa
  const handleToggleInlineCompleteActivity = (act: any) => {
    if (!deal || !act) return;
    if (!requireLinkedContactBeforeMutation()) return;
    if (act.status === "completed" || act.status === "done") {
      toast.info("Esta tarefa já foi concluída e não pode ser reativada.");
      return;
    }
    if (completingInlineActivityId === act.id) {
      setCompletingInlineActivityId(null);
      setInlineCompletionNote("");
      return;
    }
    setReschedulingActivityId(null);
    setCompletingInlineActivityId(act.id);
    setInlineCompletionNote("");
  };

  const handleSaveInlineCompleteActivity = async (activityId: string) => {
    if (!deal || !activityId || isSavingInlineCompletion) return;
    if (!requireLinkedContactBeforeMutation()) return;
    const trimmedNote = inlineCompletionNote.trim();
    setIsSavingInlineCompletion(true);
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/activities/${activityId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "completed",
          ...(trimmedNote ? { completionNote: trimmedNote } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao concluir tarefa.");
      }
      invalidateDealCache(deal.id);
      toast.success(
        trimmedNote ? "Tarefa concluída e anotação registrada!" : "Tarefa concluída!"
      );
      setCompletingInlineActivityId(null);
      setInlineCompletionNote("");
      await loadDealDetail(true, true);
      if (onDealUpdated && deal) onDealUpdated(deal);
      window.dispatchEvent(
        new CustomEvent("crm:deal-task-completed", {
          detail: { dealId: deal.id, activityId },
        })
      );
    } catch (err: any) {
      toast.error(err.message || "Falha ao concluir tarefa.");
    } finally {
      setIsSavingInlineCompletion(false);
    }
  };

  // Solicitar Confirmação antes de Concluir Atividade Comercial (atalho superior)
  const handleCompleteActivity = (activityId: string) => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    const found =
      deal.activities?.find((a: any) => a.id === activityId) ||
      (deal.nextTask?.id === activityId ? deal.nextTask : null);
    if (found && (found.status === "completed" || found.status === "done")) {
      toast.info("Esta tarefa já foi concluída e não pode ser reativada.");
      return;
    }
    setModalCompletionNote("");
    setActivityToCompleteConfirm({
      id: activityId,
      title: found?.title || "Tarefa comercial",
      type: found?.type || "task",
      dueDate: found?.dueDate || null,
    });
  };

  const confirmCompleteActivity = async () => {
    if (!deal || !activityToCompleteConfirm) return;
    if (!requireLinkedContactBeforeMutation()) return;
    const trimmedNote = modalCompletionNote.trim();
    setIsConfirmingActivityComplete(true);
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/activities/${activityToCompleteConfirm.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "completed",
          ...(trimmedNote ? { completionNote: trimmedNote } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao concluir tarefa.");
      }
      invalidateDealCache(deal.id);
      toast.success(
        trimmedNote ? "Tarefa concluída e anotação registrada!" : "Tarefa concluída!"
      );
      const completedId = activityToCompleteConfirm.id;
      setActivityToCompleteConfirm(null);
      setModalCompletionNote("");
      if (completingInlineActivityId === completedId) {
        setCompletingInlineActivityId(null);
        setInlineCompletionNote("");
      }
      await loadDealDetail(true, true);
      if (onDealUpdated && deal) onDealUpdated(deal);
      window.dispatchEvent(
        new CustomEvent("crm:deal-task-completed", {
          detail: { dealId: deal.id, activityId: completedId },
        })
      );
    } catch (err: any) {
      toast.error(err.message || "Falha ao concluir tarefa.");
    } finally {
      setIsConfirmingActivityComplete(false);
    }
  };

  // Reabrir Atividade Comercial (apenas para tarefas canceladas — tarefas concluídas são permanentes)
  const handleReopenActivity = async (activityId: string) => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/activities/${activityId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "pending" }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao reabrir tarefa.");
      }
      toast.success("Tarefa reaberta como pendente!");
      await loadDealDetail();
      if (onDealUpdated && deal) onDealUpdated(deal);
    } catch (err: any) {
      toast.error(err.message || "Falha ao reabrir tarefa.");
    }
  };

  // Cancelar Atividade Comercial
  const handleCancelActivity = async (activityId: string) => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/activities/${activityId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "cancelled" }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao cancelar tarefa.");
      }
      toast.success("Tarefa cancelada.");
      await loadDealDetail();
      if (onDealUpdated && deal) onDealUpdated(deal);
    } catch (err: any) {
      toast.error(err.message || "Falha ao cancelar tarefa.");
    }
  };

  // Reagendar Atividade Comercial
  const handleRescheduleActivity = async (activityId: string, newDueDate: string) => {
    if (!deal || !newDueDate) return;
    if (!requireLinkedContactBeforeMutation()) return;
    setReschedulingLoading(true);
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/activities/${activityId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dueDate: newDueDate }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao reagendar tarefa.");
      }
      toast.success("Tarefa reagendada com sucesso!");
      setReschedulingActivityId(null);
      setRescheduleDueDate("");
      await loadDealDetail();
      if (onDealUpdated && deal) onDealUpdated(deal);
    } catch (err: any) {
      toast.error(err.message || "Falha ao reagendar tarefa.");
    } finally {
      setReschedulingLoading(false);
    }
  };

  // Excluir Atividade Comercial
  const handleDeleteActivity = async (activityId: string) => {
    if (!deal) return;
    if (!requireLinkedContactBeforeMutation()) return;
    if (!confirm("Deseja realmente remover esta atividade?")) return;
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/activities/${activityId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao excluir atividade.");
      }
      toast.success("Atividade excluída.");
      await loadDealDetail();
      if (onDealUpdated && deal) onDealUpdated(deal);
    } catch (err: any) {
      toast.error(err.message || "Falha ao excluir atividade.");
    }
  };

  // Abrir conversa vinculada diretamente no chat
  const handleOpenConversation = (conversationId: string) => {
    onOpenConversation(conversationId);
  };

  // Abrir outra negociação vinculada (Aba Negociações / Empresa / Eventos RD)
  const handleOpenRelatedDeal = React.useCallback(
    (targetDealId: string) => {
      if (!targetDealId || targetDealId === (deal?.id || dealId)) return;
      if (onOpenDeal) {
        onOpenDeal(targetDealId);
        return;
      }
      if (typeof window !== "undefined") {
        window.location.assign(`/crm/deals/${encodeURIComponent(targetDealId)}?from=crm`);
      }
    },
    [onOpenDeal, deal?.id, dealId],
  );

  // Remover evidência comercial
  const handleRemoveEvidence = async (evidenceId: string) => {
    if (!dealId) return;
    if (!requireLinkedContactBeforeMutation()) return;
    try {
      const res = await fetch(`/api/crm/deals/${dealId}/evidence?evidenceId=${evidenceId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Erro ao remover evidência.");
      toast.success("Evidência removida com sucesso.");
      loadDealDetail();
    } catch (err: any) {
      toast.error(err.message || "Falha ao remover evidência.");
    }
  };

  // Trilha de etapas do funil real do negócio (inclui etapas ocultas enviáveis quando configuradas)
  const rawStagesForTrack =
    deal?.pipeline?.allStages && deal.pipeline.allStages.length > 0
      ? deal.pipeline.allStages
      : deal?.pipeline?.stages && deal.pipeline.stages.length > 0
      ? deal.pipeline.stages
      : pipelineStages;
  const effectiveStages: Array<{ id: string; name: string; orderIndex: number; isVisible?: boolean }> =
    rawStagesForTrack.map((s: any) => ({
      id: s.id,
      name: s.name,
      orderIndex: s.orderIndex ?? 0,
      isVisible: s.isVisible !== false,
    }));
  const sortedStages = [...effectiveStages].sort((a, b) => a.orderIndex - b.orderIndex);
  const currentStageIndex = sortedStages.findIndex((s) => s.id === deal?.stageId);

  // Formatação de valor: distinção estrita entre null e zero
  const isNullValue = deal?.value === null || deal?.value === undefined;
  const rawValue = !isNullValue ? Number(deal.value) : null;
  const formattedValue = rawValue !== null && !isNaN(rawValue)
    ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(rawValue)
    : "Adicionar valor";

  // Linha do tempo unificada combinando eventos, tarefas, notas, propostas, evidências, arquivos, emails e questionários
  const unifiedTimeline = React.useMemo(() => {
    if (!deal) return [];
    const aiPersona = getAiPersona(chatContext?.tenant);
    const resolveAvatar = (
      authorName?: string | null,
      operatorId?: string | null,
      directAvatar?: string | null
    ): string | null => {
      if (directAvatar && (directAvatar.startsWith("/") || directAvatar.startsWith("http") || directAvatar.startsWith("data:"))) return directAvatar;
      const cleanName = (authorName || "").trim().toLowerCase();
      if (cleanName && cleanName === aiPersona.name.toLowerCase()) {
        return aiPersona.avatarUrl || null;
      }
      const opObj = operators?.find(
        (op: any) =>
          (operatorId && op.id === operatorId) ||
          (op.name && cleanName && op.name.trim().toLowerCase() === cleanName)
      );
      if (opObj?.avatar) return opObj.avatar;
      if (
        operatorProfile?.avatar &&
        ((operatorId && operatorProfile.id === operatorId) ||
          (operatorProfile.name && cleanName && operatorProfile.name.trim().toLowerCase() === cleanName))
      ) {
        return operatorProfile.avatar;
      }
      return null;
    };

    const items: Array<{
      id: string;
      category: "event" | "activity" | "proposal" | "evidence" | "file" | "email" | "questionnaire" | "conversion" | "opportunity" | "automation" | "commercial";
      title: string;
      description?: string | null;
      author: string;
      authorAvatar?: string | null;
      date: Date;
      iconType: string;
      badgeColor: string;
      isNote?: boolean;
      isPinned?: boolean;
      pinnedAt?: Date | null;
      pinnedByOperatorName?: string | null;
      noteTaskCompletionTitle?: string | null;
      noteDisplayTitle?: string | null;
      isRdImport?: boolean;
      isAiAuthor?: boolean;
      activityId?: string;
      editHistory?: DealNoteEditEntry[];
      source: "conversas" | "crm" | "marketing";
      marketingEvent?: JourneyEvent;
      conversationWindow24h?: {
        conversationId: string | null;
        messagesCount: number;
        mediaCount: number;
        windowStartAt: string | null;
        windowEndAt: string | null;
        lastMessagePreview: string | null;
        actors: string[];
      } | null;
    }> = [];

    // 1. Eventos de auditoria
    const stageNames = new Map<string, string>(
      (deal.pipeline?.stages?.length ? deal.pipeline.stages : pipelineStages).map(
        (stage: { id: string; name: string }) => [stage.id, stage.name],
      ),
    );
    (deal.events || []).forEach((evt: any) => {
      // Ignorar evento de auditoria se for criação/edição/fixação de nota comercial (já refletido no próprio card de anotação)
      if (evt.eventType === "note_created") return;
      if (
        (evt.eventType === "note_updated" ||
          evt.eventType === "note_pinned" ||
          evt.eventType === "note_unpinned") &&
        deal.activities?.some((a: any) => a.id === evt.metadata?.activityId)
      ) {
        return;
      }
      if (evt.eventType === "conversation_action" && deal.activities?.some((activity: any) => activity.id === `chat-${evt.metadata?.messageId}` || activity.id === `brief-${evt.metadata?.messageId}`)) return;
      const rawActionType = String(
        evt.metadata?.attendanceEventType || evt.metadata?.actionType || ""
      ).trim();
      if (
        evt.eventType === "conversation_action" &&
        (rawActionType === "attendance.context_selected" ||
          rawActionType === "message.sending" ||
          rawActionType === "message.accepted" ||
          rawActionType === "message.delivered" ||
          rawActionType === "message.read")
      ) {
        return;
      }
      if (evt.eventType === "conversation_action" && evt.metadata?.activityId && deal.activities?.some((activity: any) => activity.id === evt.metadata.activityId)) return;

      const { title, description } = formatDealEvent(evt, stageNames, operatorsMap);
      if (title === "Nota comercial registrada") return;

      // Também ignorar activity_created se a tarefa correspondente já estiver na lista de activities
      if (
        evt.eventType === "activity_created" &&
        deal.activities?.some((a: any) => a.id === evt.metadata?.activityId)
      ) {
        return;
      }

      // Evitar duplicação visual com os cards ricos dedicados na mesma linha do tempo
      if (
        evt.eventType === "proposal_created" &&
        deal.proposals?.some(
          (p: any) =>
            p.id === evt.metadata?.proposalId ||
            p.proposalNumber === evt.metadata?.proposalNumber,
        )
      ) {
        return;
      }
      if (
        evt.eventType === "message_marked_as_evidence" &&
        deal.evidences?.some(
          (ev: any) =>
            ev.id === evt.metadata?.evidenceId ||
            ev.messageId === evt.metadata?.messageId,
        )
      ) {
        return;
      }
      if (
        evt.eventType === "deal_file_uploaded" &&
        deal.files?.some((f: any) => f.id === evt.metadata?.fileId)
      ) {
        return;
      }
      if (
        evt.eventType === "deal_email_logged" &&
        deal.emails?.some((em: any) => em.id === evt.metadata?.emailId)
      ) {
        return;
      }
      if (
        evt.eventType === "deal_questionnaire_saved" &&
        deal.questionnaires?.some((q: any) => q.id === evt.metadata?.questionnaireId)
      ) {
        return;
      }

      const resolvedEventAuthor = resolveDealEventAuthor({
        eventType: evt.eventType,
        operatorId: evt.operatorId,
        operatorName: evt.operatorName,
        operatorAvatar: evt.operatorAvatar,
        actorType: evt.actorType,
        sourceChannel: evt.sourceChannel,
        storedActorName: evt.actorName,
        metadata: evt.metadata,
        dealSource: deal.source,
        aiPersonaName: aiPersona.name,
        aiPersonaAvatarUrl: aiPersona.avatarUrl,
        lookupOperator: (id) => {
          const name = operatorsMap.get(id);
          return name ? { name } : null;
        },
      });
      const authorName = resolvedEventAuthor.authorName;
      const isAiEvent = resolvedEventAuthor.isAiOrigin;
      const isNonHumanEvent =
        isAiEvent || resolvedEventAuthor.isRdImportOrigin || resolvedEventAuthor.isRdMarketingOrigin;
      const authorAvatar = resolveAvatar(
        authorName,
        isNonHumanEvent ? null : evt.operatorId,
        isAiEvent
          ? aiPersona.avatarUrl
          : isNonHumanEvent
          ? null
          : resolvedEventAuthor.authorAvatar || evt.operatorAvatar || evt.metadata?.actorAvatar
      );

      const isConvEvent =
        String(evt.eventType || "").includes("conversation") || Boolean(evt.metadata?.conversationId);
      const isWindow24h =
        evt.eventType === "conversation_action" && rawActionType === "conversation.window_24h";

      items.push({
        id: `evt-${evt.id}`,
        category: "event",
        title,
        description,
        author: authorName,
        authorAvatar: authorAvatar || null,
        date: new Date(evt.createdAt),
        iconType: "history",
        badgeColor: isConvEvent
          ? "bg-primary/10 text-primary border border-primary/20"
          : "bg-muted text-muted-foreground",
        source: isConvEvent ? "conversas" : "crm",
        actorType: evt.actorType || evt.metadata?.actorType || null,
        actorTypeLabel: evt.actorTypeLabel || null,
        sourceChannel: evt.sourceChannel || evt.metadata?.sourceChannel || null,
        sourceChannelLabel: evt.sourceChannelLabel || null,
        clientIp: evt.clientIp || evt.metadata?.clientIp || null,
        mcpKeyLabel: evt.mcpKeyLabel || evt.metadata?.mcpKeyLabel || null,
        createdAtBrt: evt.createdAtBrt || null,
        conversationWindow24h: isWindow24h
          ? {
              conversationId: evt.metadata?.conversationId || null,
              messagesCount: Number(evt.metadata?.messagesCount || 1),
              mediaCount: Number(evt.metadata?.mediaCount || 0),
              windowStartAt: evt.metadata?.windowStartAt || null,
              windowEndAt: evt.metadata?.windowEndAt || evt.createdAt,
              lastMessagePreview: evt.metadata?.lastMessagePreview || description || null,
              actors: Array.isArray(evt.metadata?.actors) ? evt.metadata.actors : [],
            }
          : null,
      });
    });

    // 2. Atividades (Notas comerciais e Tarefas)
    (deal.activities || []).forEach((act: any) => {
      const isNote = act.type === "note";
      const titleStr = String(act.title || "");
      const classifiedAuthor = classifyDealActivityAuthor({
        id: act.id,
        title: titleStr,
        description: act.description,
        operatorId: act.operatorId,
        operatorName: act.operatorName,
        operatorAvatar: act.operatorAvatar,
        actorName: act.actorName,
        actorAvatar: act.actorAvatar,
        aiPersonaName: aiPersona.name,
        aiPersonaAvatarUrl: aiPersona.avatarUrl,
        lookupOperatorName: (id) => operatorsMap.get(id),
      });

      const authorName = classifiedAuthor.authorName;
      const isAiEvent = classifiedAuthor.isAiAuthor;
      const isNonHumanActivity =
        isAiEvent || classifiedAuthor.isRdImport || classifiedAuthor.isRdMarketing;
      const authorAvatar = resolveAvatar(
        authorName,
        isNonHumanActivity ? null : act.operatorId,
        isAiEvent
          ? aiPersona.avatarUrl
          : isNonHumanActivity
          ? null
          : classifiedAuthor.authorAvatar || act.actorAvatar || act.operatorAvatar
      );

      const taskMetaParts = [
        act.description || null,
        !isNote && act.completionNote ? `Observação na conclusão: ${act.completionNote}` : null,
        !isNote && act.assignedToOperatorName ? `Responsável: ${act.assignedToOperatorName}` : null,
        !isNote && act.dueDate ? `Prazo: ${new Date(act.dueDate).toLocaleString("pt-BR")}` : null,
      ].filter(Boolean);

      const fullNoteText = isNote
        ? (act.description || act.title || "")
        : taskMetaParts.length > 0
        ? taskMetaParts.join("\n")
        : null;

      const { noteTaskCompletionTitle, noteDisplayTitle } = resolveStructuredNoteDisplayTitle({
        title: titleStr,
        isNote,
      });

      const activityBadgeColor = isNote
        ? classifiedAuthor.isRdImport
          ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/25"
          : classifiedAuthor.isAiAuthor
          ? "bg-violet-500/10 text-violet-600 dark:text-violet-400 border border-violet-500/25"
          : "bg-primary/10 text-primary border border-primary/20"
        : "bg-muted text-muted-foreground";

      items.push({
        id: `act-${act.id}`,
        activityId: act.id,
        editHistory: Array.isArray(act.editHistory) ? act.editHistory : [],
        category: "activity",
        title: isNote
          ? "Anotação"
          : act.status === "completed"
          ? `Tarefa Concluída: ${act.title}`
          : `Tarefa: ${act.title}`,
        description: fullNoteText,
        author: authorName,
        authorAvatar: authorAvatar || null,
        date: new Date(act.createdAt),
        iconType: isNote ? "note" : "task",
        badgeColor: activityBadgeColor,
        isNote,
        isPinned: isNote && Boolean(act.isPinned),
        pinnedAt: isNote && act.pinnedAt ? new Date(act.pinnedAt) : null,
        pinnedByOperatorName: isNote
          ? act.pinnedByOperatorName ||
            (act.pinnedByOperatorId ? operatorsMap.get(act.pinnedByOperatorId) : null) ||
            null
          : null,
        noteTaskCompletionTitle,
        noteDisplayTitle,
        isRdImport: classifiedAuthor.isRdImport,
        isAiAuthor: classifiedAuthor.isAiAuthor,
        source: act.conversationId ? "conversas" : "crm",
      });
    });

    // 3. Propostas Comerciais
    (deal.proposals || []).forEach((prop: any) => {
      const authorName = prop.createdByName || "Comercial";
      items.push({
        id: `prop-${prop.id}`,
        category: "proposal",
        title: `Proposta Comercial ${prop.proposalNumber} (${prop.status})`,
        description: `Valor Total: R$ ${Number(prop.total || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2 })} | Itens: ${Array.isArray(prop.items) ? prop.items.length : 0}`,
        author: authorName,
        authorAvatar: resolveAvatar(authorName, prop.createdOperatorId),
        date: new Date(prop.createdAt),
        iconType: "proposal",
        badgeColor: "bg-muted text-muted-foreground",
        source: "crm",
      });
    });

    // 4. Evidências Comerciais
    (deal.evidences || []).forEach((evi: any) => {
      const authorName = evi.createdByName || evi.message?.senderName || "Chat";
      const rawMsgContent = String(evi.message?.content || evi.message?.text || "").trim();
      const isMediaEvidence = rawMsgContent.includes("[MEDIA:") || rawMsgContent.includes("[LOCAL_MEDIA:");
      const eviDescription = isMediaEvidence
        ? [rawMsgContent, evi.note || evi.notes].filter(Boolean).join("\n")
        : rawMsgContent
        ? `"${rawMsgContent.substring(0, 240)}"`
        : evi.note || evi.notes || null;
      items.push({
        id: `evi-${evi.id}`,
        category: "evidence",
        title: `Evidência Marcada (${evi.evidenceType || "Mensagem"})`,
        description: eviDescription,
        author: authorName,
        authorAvatar: resolveAvatar(authorName, evi.createdByOperatorId),
        date: new Date(evi.createdAt),
        iconType: "evidence",
        badgeColor: "bg-muted text-muted-foreground",
        source: "conversas",
      });
    });

    // 5. Arquivos Anexados
    (deal.files || []).forEach((file: any) => {
      const authorName =
        file.uploaderName ||
        file.uploadedByName ||
        (file.uploadedByOperatorId ? operatorsMap.get(file.uploadedByOperatorId) : null) ||
        "Operador";
      const isAiEvent = authorName === aiPersona.name;
      const authorAvatar = resolveAvatar(
        authorName,
        file.uploadedByOperatorId,
        file.uploaderAvatar
      );
      items.push({
        id: `file-${file.id}`,
        category: "file",
        title: `Arquivo Anexado: ${file.fileName}`,
        description: file.fileSize ? `Tamanho: ${formatBytes(file.fileSize)}` : null,
        author: authorName,
        authorAvatar: authorAvatar || null,
        date: new Date(file.createdAt),
        iconType: "file",
        badgeColor: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
        source: file.conversationId ? "conversas" : "crm",
      });
    });

    // 6. E-mails
    (deal.emails || []).forEach((email: any) => {
      items.push({
        id: `email-${email.id}`,
        category: "email",
        title: `${email.isVerified && email.metadata?.delivery === "smtp_accepted" ? "E-mail Enviado" : "E-mail registrado manualmente"}: ${email.subject || "Sem assunto"}`,
        description: email.bodyText ? email.bodyText.substring(0, 300) : null,
        author: email.fromAddress || "Comercial",
        date: new Date(email.createdAt),
        iconType: "email",
        badgeColor: "bg-purple-500/10 text-purple-600 dark:text-purple-400",
        source: "crm",
      });
    });

    // 7. Questionários Respondidos
    (deal.questionnaires || []).forEach((q: any) => {
      items.push({
        id: `q-${q.id}`,
        category: "questionnaire",
        title: `Questionário Preenchido: ${q.title || "Briefing Comercial"}`,
        description: null,
        author: q.createdByName || "Comercial",
        date: new Date(q.createdAt),
        iconType: "questionnaire",
        badgeColor: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
        source: "crm",
      });
    });

    (rdJourney.data?.events || []).forEach(event=>items.push({
      id: `rd-${event.key}`, category: event.eventType === "CONVERSION" ? "conversion" : event.eventType === "AUTOMATION" ? "automation" : event.eventType === "SALE" || event.eventType === "OPPORTUNITY_LOST" ? "commercial" : "opportunity",
      title: event.label || (event.eventType === "CONVERSION" ? `Converteu em ${event.identifier || "evento sem identificador"}` : "Marcado como oportunidade"),
      description: [`Contato: ${rdJourney.data!.contactName}`, `Fonte: ${event.source || "Não informada"}`, `Campanha: ${event.campaign || "Não informada"}`, event.medium ? `Mídia: ${event.medium}` : "", event.funnelName ? `Funil RD Marketing: ${event.funnelName}` : "", event.observedSource ? `Origem do perfil no aviso: ${event.observedSource}` : "", event.observedCampaign ? `Campanha do perfil no aviso: ${event.observedCampaign}` : "", event.observedLifecycle ? `Estágio de Marketing no aviso: ${event.observedLifecycle}` : "", event.details || "", event.eventType === "AUTOMATION" ? "Data de recebimento do aviso deste ponto do fluxo." : ""].filter(Boolean).join("\n"),
      author: "RD Marketing", date: new Date(event.date || NaN), iconType: "history", badgeColor: "bg-primary/10 text-primary", source: "marketing", marketingEvent: event,
    }));
    // Anotações fixadas aparecem sempre no topo (da mais recentemente fixada para a mais antiga);
    // demais eventos seguem ordem cronológica decrescente (eventos sem data ficam por último).
    items.sort((a, b) => {
      const aPinned = a.isNote && a.isPinned ? 1 : 0;
      const bPinned = b.isNote && b.isPinned ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
      if (aPinned && bPinned) {
        const aPinTime = a.pinnedAt && Number.isFinite(a.pinnedAt.getTime()) ? a.pinnedAt.getTime() : -Infinity;
        const bPinTime = b.pinnedAt && Number.isFinite(b.pinnedAt.getTime()) ? b.pinnedAt.getTime() : -Infinity;
        if (aPinTime !== bPinTime) return bPinTime - aPinTime;
      }
      return (Number.isFinite(b.date.getTime()) ? b.date.getTime() : -Infinity) - (Number.isFinite(a.date.getTime()) ? a.date.getTime() : -Infinity);
    });
    return items;
  }, [deal, operatorsMap, pipelineStages, operators, operatorProfile, rdJourney.data, chatContext?.tenant]);

  const filteredTimeline = React.useMemo(() => {
    return unifiedTimeline.filter((item) => {
      if (historySourceFilter === "conversas" && item.source !== "conversas") return false;
      if (historySourceFilter === "crm" && item.source !== "crm") return false;
      if (historySourceFilter === "marketing" && item.source !== "marketing") return false;
      if (historyFilter !== "all" && item.category !== historyFilter) return false;
      return true;
    });
  }, [unifiedTimeline, historySourceFilter, historyFilter]);

  if (!isOpen || !dealId) return null;

  return (
    <div className="crm-deal-detail bg-card h-full flex flex-col overflow-hidden">
      <div className="relative flex flex-col h-full w-full bg-card overflow-hidden">
        {/* Cabeçalho Superior Unificado */}
        <div data-tour="deal.header" className="border-b border-border bg-card px-3.5 py-2 md:px-5 md:py-3 shrink-0">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 md:gap-4 md:flex-wrap">
            {/* Esquerda: Voltar ao CRM + Nome da Negociação + Metas (Funil, Empresa, Status, IA Avaliar) */}
            <div className="flex items-center gap-2 md:gap-3 min-w-0 flex-wrap">
              <SystemTooltip content={backLabel || "Voltar ao CRM"}>
                {backHref ? (
                  <AppNavLink
                    href={backHref}
                    onNavigate={onClose}
                    aria-label={backLabel || "Voltar ao CRM"}
                    className="inline-flex min-h-10 min-w-10 md:min-h-0 md:min-w-0 items-center justify-center gap-1.5 text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-muted py-1.5 px-2.5 rounded-lg transition-colors cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    <span className="hidden sm:inline">{backLabel || "Voltar ao CRM"}</span>
                  </AppNavLink>
                ) : (
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label={backLabel || "Voltar ao CRM"}
                    className="inline-flex min-h-10 min-w-10 md:min-h-0 md:min-w-0 items-center justify-center gap-1.5 text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-muted py-1.5 px-2.5 rounded-lg transition-colors cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    <span className="hidden sm:inline">{backLabel || "Voltar ao CRM"}</span>
                  </button>
                )}
              </SystemTooltip>

              <div className="h-4 w-px bg-border/80 shrink-0 hidden sm:block" />

              {/* Nome da Negociação */}
              <SystemTooltip content={deal?.title || dealPreview?.title || "Negociação"}>
                <h2 className="text-sm sm:text-base font-extrabold text-foreground truncate max-w-[calc(100%-3.5rem)] sm:max-w-md cursor-default">
                  {deal?.title || dealPreview?.title || (loading ? "Carregando negociação..." : "")}
                </h2>
              </SystemTooltip>

              {!loading && deal && (
                <div className="flex items-center gap-1.5 md:gap-2 flex-wrap">
                  {/* Protocolo / OS copiável (modo Pós-Venda / Suporte) */}
                  {isServiceMode && deal.protocolNumber && (
                    <SystemTooltip content="Clique para copiar o número de protocolo">
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(deal.protocolNumber);
                          toast.success(`Protocolo ${deal.protocolNumber} copiado!`);
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2.5 py-0.5 font-mono text-[11px] font-extrabold text-foreground hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
                      >
                        <span>#{deal.protocolNumber}</span>
                        <Copy className="h-2.5 w-2.5 opacity-60" />
                      </button>
                    </SystemTooltip>
                  )}

                  {/* 1. Status Badge Padronizado */}
                  <DealStatusBadge status={deal.status} mode={pipelineMode} size="sm" className="rounded-full" />

                  {/* Prioridade e SLA ao vivo (modo Pós-Venda / Suporte) */}
                  {isServiceMode && servicePriorityMeta && (
                    <SystemTooltip content={`Prioridade: ${servicePriorityMeta.label}`}>
                      <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${servicePriorityMeta.badgeClass}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${servicePriorityMeta.dotClass}`} />
                        {servicePriorityMeta.shortLabel}
                      </span>
                    </SystemTooltip>
                  )}

                  {isServiceMode && serviceSlaSnapshot && serviceSlaSnapshot.state !== "none" && (
                    <SystemTooltip content={serviceSlaSnapshot.label}>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold tabular-nums ${
                          serviceSlaSnapshot.state === "breached" || serviceSlaSnapshot.state === "missed"
                            ? "bg-primary/12 text-primary border-primary/30"
                            : serviceSlaSnapshot.state === "warning"
                              ? "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/30"
                              : serviceSlaSnapshot.state === "paused"
                                ? "bg-muted text-muted-foreground border-border"
                                : "bg-muted/70 text-foreground/80 border-border"
                        }`}
                      >
                        <Clock className="h-2.5 w-2.5 shrink-0" />
                        {serviceSlaSnapshot.shortLabel}
                      </span>
                    </SystemTooltip>
                  )}

                  {isServiceMode && (deal.reopenCount || 0) > 0 && (
                    <SystemTooltip content={`Este chamado foi reaberto ${deal.reopenCount} vez(es)`}>
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-400">
                        <RotateCcw className="h-2.5 w-2.5" />
                        Reaberto {deal.reopenCount}x
                      </span>
                    </SystemTooltip>
                  )}

                  {/* 2. Funil com Menu Suspenso */}
                  <DropdownMenu>
                    <SystemTooltip content="Clique para alterar o funil">
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex min-h-8 md:min-h-0 items-center gap-1 rounded-md bg-primary/10 px-2.5 md:px-2 py-0.5 text-[11px] font-bold text-primary hover:bg-primary/20 transition-colors cursor-pointer"
                        >
                          <span>{deal.pipeline?.name || "Funil Comercial"}</span>
                          <ChevronDown className="h-3 w-3 opacity-70" />
                        </button>
                      </DropdownMenuTrigger>
                    </SystemTooltip>
                    <DropdownMenuContent align="start" className="w-56 p-1">
                      <div className="px-2 py-1.5 text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                        Mudar de Funil
                      </div>
                      {availablePipelines.map((p) => {
                        const isCurrent = p.id === (deal.pipelineId || deal.pipeline?.id);
                        const isHiddenPipe = p.isVisible === false;
                        return (
                          <DropdownMenuItem
                            key={p.id}
                            onClick={() => handleSwitchPipeline(p.id)}
                            className="flex items-center justify-between text-xs font-medium cursor-pointer"
                          >
                            <span className="flex items-center gap-1.5 min-w-0 truncate">
                              <span className={isCurrent ? "font-bold text-primary truncate" : "text-foreground truncate"}>
                                {p.name}
                              </span>
                              {isHiddenPipe && (
                                <EyeOff className="h-3 w-3 text-amber-500 shrink-0" />
                              )}
                            </span>
                            {isCurrent && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                          </DropdownMenuItem>
                        );
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>

                  {/* 3. Avaliar */}
                  {deal.aiPriorityScore !== null && deal.aiPriorityScore !== undefined && (
                    <SystemTooltip
                      className="max-w-md whitespace-normal leading-relaxed text-left py-2 px-3"
                      content={
                        <div className="space-y-1">
                          <div className="font-bold text-[11px] flex items-center gap-1.5">
                            <Sparkles className="h-3 w-3 text-primary shrink-0" />
                            <span>
                              Diagnóstico Comercial IA — {deal.aiPriorityScore} pts ({deal.aiPriorityLevel || "média"})
                            </span>
                          </div>
                          <p className="text-[11px] opacity-95">
                            {(deal.aiPriorityReason || "Prioridade comercial calculada por critérios explicáveis e IA.")
                              .replace(/^\[(IA Vertex|Critério Comercial Heurístico)\]:?\s*/i, "")}
                          </p>
                        </div>
                      }
                    >
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold cursor-help ${
                          deal.aiPriorityLevel === "critica"
                            ? "bg-destructive/10 text-destructive border border-destructive/30"
                            : deal.aiPriorityLevel === "alta"
                            ? "bg-primary/10 text-primary border border-primary/30"
                            : "bg-muted text-muted-foreground border border-border"
                        }`}
                      >
                        <Sparkles className="h-2.5 w-2.5 text-primary" />
                        <span>IA: {deal.aiPriorityScore} pts ({deal.aiPriorityLevel || "normal"})</span>
                      </span>
                    </SystemTooltip>
                  )}

                  <SystemTooltip content="Avaliar negociação e conversa completa do atendimento com IA">
                    <button
                      type="button"
                      disabled={calculatingPriority}
                      data-tour="deal.priority" onClick={handleCalculateAiPriority}
                      className="inline-flex min-h-8 md:min-h-0 items-center gap-1 px-1.5 md:px-0 text-[11px] font-bold text-primary hover:underline cursor-pointer disabled:opacity-50"
                    >
                      {calculatingPriority ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      <span>{calculatingPriority ? "Avaliando conversa..." : "Avaliar"}</span>
                    </button>
                  </SystemTooltip>

                  {/* 4. Empresa (sempre o nome completo, sem limite de caracteres) */}
                  {deal.account && (
                    <SystemTooltip content="Ver ficha do cliente">
                      <button
                        type="button"
                        onClick={() => setIsAccountDetailOpen(true)}
                        className="inline-flex items-center gap-1.5 text-[11px] font-bold text-foreground hover:text-primary transition-colors cursor-pointer"
                      >
                        <span className="underline decoration-dotted whitespace-nowrap">{deal.account.name}</span>
                      </button>
                    </SystemTooltip>
                  )}
                </div>
              )}
            </div>

            {/* Direita: Ações Terminais no mesmo cabeçalho (com rolagem horizontal + pista visual no mobile) */}
            <div className="relative -mx-1 px-1 md:mx-0 md:px-0 min-w-0">
              <div className="flex items-center gap-1.5 md:gap-2 overflow-x-auto md:overflow-visible scrollbar-none pr-8 md:pr-0 md:flex-wrap">
                {!loading && deal && (
                  <>
                    {canDuplicateDeal && (
                      <SystemTooltip content="Duplicar negociação">
                        <button
                          type="button"
                          onClick={() => setIsDuplicateModalOpen(true)}
                          className="flex h-9 min-h-9 md:h-8 md:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-bold text-foreground hover:bg-muted transition-colors cursor-pointer"
                        >
                          <Copy className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>Duplicar</span>
                        </button>
                      </SystemTooltip>
                    )}

                    {canDeleteDeal && (
                      <SystemTooltip content="Excluir negociação">
                        <button
                          type="button"
                          onClick={() => setIsDeleteModalOpen(true)}
                          className="flex h-9 min-h-9 md:h-8 md:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-destructive/30 bg-destructive/10 px-3 text-xs font-bold text-destructive hover:bg-destructive/20 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Excluir</span>
                        </button>
                      </SystemTooltip>
                    )}

                    {isServiceMode && commercialTargetPipelines.length > 0 && (
                      <SystemTooltip content="Criar oportunidade no funil comercial vinculada a este chamado (peças, upgrade ou nova venda)">
                        <button
                          type="button"
                          onClick={handleOpenConvertModal}
                          className="flex h-9 min-h-9 md:h-8 md:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-bold text-foreground hover:border-primary/40 hover:bg-primary/[0.06] hover:text-primary transition-colors cursor-pointer"
                        >
                          <ArrowUpRight className="h-3.5 w-3.5 text-primary" />
                          <span>Gerar oportunidade</span>
                        </button>
                      </SystemTooltip>
                    )}

                    {deal.status === "open" && (
                      <SystemTooltip
                        content={
                          isServiceMode
                            ? "Colocar chamado em Aguardando (pausa o relógio de SLA)"
                            : "Pausar negociação"
                        }
                      >
                        <button
                          onClick={() => {
                            if (!requireLinkedContactBeforeMutation()) return;
                            setShowWinPrompt(false);
                            setShowLossPrompt(false);
                            setShowPausePrompt(true);
                          }}
                          className="flex h-9 min-h-9 md:h-8 md:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-bold text-foreground hover:bg-muted transition-colors cursor-pointer"
                        >
                          <PauseCircle className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>{isServiceMode ? "Aguardar" : "Pausar"}</span>
                        </button>
                      </SystemTooltip>
                    )}

                    {deal.status === "paused" && (
                      <SystemTooltip
                        content={
                          isServiceMode
                            ? "Retomar chamado (volta para Em atendimento e reativa SLA)"
                            : "Retomar negociação (voltar para Em andamento)"
                        }
                      >
                        <button
                          onClick={handleReopen}
                          className="flex h-9 min-h-9 md:h-8 md:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-bold text-foreground hover:bg-muted transition-colors cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>{isServiceMode ? "Retomar Chamado" : "Retomar Negociação"}</span>
                        </button>
                      </SystemTooltip>
                    )}

                    {(deal.status === "open" || deal.status === "paused") && (
                      <>
                        <SystemTooltip content={isServiceMode ? "Cancelar chamado / encerrar como improcedente" : "Marcar como Perdido"}>
                          <button
                            onClick={() => {
                              if (!requireLinkedContactBeforeMutation()) return;
                              setShowWinPrompt(false);
                              setShowPausePrompt(false);
                              setPendingWinStage(null);
                              setPendingLossStage(null);
                              setLossReason("");
                              setShowLossPrompt(true);
                            }}
                            className="flex h-9 min-h-9 md:h-8 md:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary/20 transition-colors cursor-pointer"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>{isServiceMode ? "Cancelar chamado" : "Marcar perda"}</span>
                          </button>
                        </SystemTooltip>
                        <SystemTooltip content={isServiceMode ? "Finalizar / resolver chamado" : "Marcar como Ganho"}>
                          <button
                            onClick={() => {
                              if (!requireLinkedContactBeforeMutation()) return;
                              setShowLossPrompt(false);
                              setShowPausePrompt(false);
                              setPendingWinStage(null);
                              if (isServiceMode) {
                                setResolutionOutcome(deal.resolutionOutcome || "");
                                setIsRetentionSaved(Boolean(deal.isRetentionSaved));
                              }
                              setShowWinPrompt(true);
                            }}
                            className="flex h-9 min-h-9 md:h-8 md:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-bold text-primary-foreground shadow-sm hover:opacity-90 transition-opacity cursor-pointer"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>{isServiceMode ? "Finalizar chamado" : "Marcar venda"}</span>
                          </button>
                        </SystemTooltip>
                      </>
                    )}

                    {(deal.status === "won" || deal.status === "lost") && (
                      <button
                        onClick={handleReopen}
                        className="flex h-9 min-h-9 md:h-8 md:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-semibold text-foreground hover:bg-muted transition-colors cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5 text-muted-foreground" />
                        <span>{isServiceMode ? "Reabrir Chamado" : "Reabrir Negociação"}</span>
                      </button>
                    )}
                  </>
                )}
                {canSendSupervisorWhisper && deal?.id && (
                  <SystemTooltip content="Enviar sussurro / cobrança ao vendedor sobre esta negociação">
                    <button
                      type="button"
                      onClick={() => setIsWhisperModalOpen(true)}
                      className="flex h-9 min-h-9 md:h-8 md:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-primary/35 bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary/20 transition-colors cursor-pointer"
                    >
                      <Megaphone className="h-3.5 w-3.5" />
                      <span>Sussurrar</span>
                    </button>
                  </SystemTooltip>
                )}
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-card to-transparent md:hidden"
              />
            </div>
          </div>

          {/* Modal / Prompt de Ganho (Comercial) ou Finalização (Pós-Venda / Suporte) */}
          {showWinPrompt && (
            <div className="mt-3 rounded-xl border border-border bg-muted/25 p-3 animate-in fade-in space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-foreground">
                  {isServiceMode
                    ? `Finalizar Chamado / Atendimento${pendingWinStage ? ` · Etapa: ${pendingWinStage.name}` : ""}`
                    : "Confirmar Ganho da Negociação"}
                </span>
                {isServiceMode && serviceConfig.requireResolutionOutcome && (
                  <span className="text-[11px] font-semibold text-primary">
                    Desfecho obrigatório *
                  </span>
                )}
              </div>

              {isServiceMode ? (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-2">
                    <CatalogSelect
                      kind="resolution_outcome"
                      value={resolutionOutcome}
                      onChange={(val) => {
                        setResolutionOutcome(val);
                        if (isRetentionOutcome(val)) setIsRetentionSaved(true);
                      }}
                      pipelineId={deal?.pipelineId || deal?.pipeline?.id}
                      stageId={pendingWinStage?.id || deal?.stageId}
                      className="h-8 flex-1 min-w-[220px] rounded-lg border-border bg-card text-xs"
                      placeholder={
                        serviceConfig.requireResolutionOutcome
                          ? "Selecione o desfecho da resolução *"
                          : "Selecione o desfecho da resolução (opcional)"
                      }
                    />
                    <button
                      data-tour="deal.outcomes"
                      data-training-save="true"
                      type="button"
                      disabled={serviceConfig.requireResolutionOutcome && !resolutionOutcome.trim()}
                      onClick={handleConfirmWin}
                      className="h-8 px-4 rounded-lg bg-primary text-xs font-bold text-primary-foreground hover:opacity-90 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Finalizar Chamado
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowWinPrompt(false);
                        setPendingWinStage(null);
                      }}
                      className="h-8 px-3 rounded-lg border border-border text-xs text-muted-foreground hover:bg-muted cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                    <Checkbox
                      checked={isRetentionSaved}
                      onCheckedChange={(checked) => setIsRetentionSaved(Boolean(checked))}
                    />
                    <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                    <span>Cliente retido / Devolução revertida</span>
                  </label>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    placeholder="Motivo do ganho (opcional, ex: Melhor preço)..."
                    value={winReason}
                    onChange={(e) => setWinReason(e.target.value)}
                    className="h-9 md:h-8 min-w-[200px] flex-1 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                  <button
                    data-tour="deal.outcomes" data-training-save="true" onClick={handleConfirmWin}
                    className="h-9 md:h-8 px-4 rounded-lg bg-primary text-xs font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                  >
                    Confirmar Venda
                  </button>
                  <button
                    onClick={() => setShowWinPrompt(false)}
                    className="h-9 md:h-8 px-3 rounded-lg border border-border text-xs text-muted-foreground hover:bg-muted cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Modal / Prompt de Perda (Comercial) ou Cancelamento (Pós-Venda / Suporte) */}
          {showLossPrompt && (
            <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 p-3 animate-in fade-in">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <span className="text-xs font-bold text-red-800 dark:text-red-300">
                  {isServiceMode
                    ? "Cancelar / Encerrar Chamado como Improcedente"
                    : "Confirmar Perda da Negociação"}
                  {pendingLossStage ? ` · Etapa: ${pendingLossStage.name}` : ""}
                </span>
                <span className="text-[11px] font-semibold text-red-700/90 dark:text-red-300/90">
                  Motivo obrigatório *
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <CatalogSelect
                  kind={isServiceMode ? "cancel_reason" : "loss_reason"}
                  value={lossReason}
                  onChange={setLossReason}
                  pipelineId={deal?.pipelineId || deal?.pipeline?.id}
                  stageId={pendingLossStage?.id || deal?.stageId}
                  className="h-9 md:h-8 min-w-[200px] flex-1 rounded-lg border-red-500/40 bg-card text-xs"
                  placeholder={
                    isServiceMode
                      ? "Selecione o motivo do cancelamento *"
                      : "Selecione o motivo de perda *"
                  }
                />
                <SystemTooltip
                  content={
                    !lossReason.trim()
                      ? isServiceMode
                        ? "Selecione um motivo de cancelamento antes de confirmar"
                        : "Selecione um motivo de perda antes de confirmar"
                      : isServiceMode
                        ? "Confirmar cancelamento do chamado"
                        : "Confirmar perda da negociação"
                  }
                >
                  <button
                    type="button"
                    onClick={handleConfirmLoss}
                    disabled={!lossReason.trim()}
                    className="h-9 md:h-8 px-4 rounded-lg bg-red-600 text-xs font-bold text-white hover:bg-red-700 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-red-600"
                  >
                    {isServiceMode ? "Confirmar Cancelamento" : "Confirmar Perda"}
                  </button>
                </SystemTooltip>
                <button
                  type="button"
                  onClick={() => {
                    setShowLossPrompt(false);
                    setLossReason("");
                    setPendingLossStage(null);
                  }}
                  className="h-9 md:h-8 px-3 rounded-lg border border-border text-xs text-muted-foreground hover:bg-muted cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* Modal / Prompt de Pausa (Comercial) ou Aguardando (Pós-Venda / Suporte) */}
          {showPausePrompt && (
            <div className="mt-3 rounded-xl border border-border bg-muted/50 p-3 animate-in fade-in">
              <span className="text-xs font-bold text-foreground block mb-1.5">
                {isServiceMode
                  ? "Colocar Chamado em Aguardando (pausa o relógio de SLA)"
                  : "Confirmar Pausa da Negociação"}
              </span>
              <div className="flex flex-wrap gap-2">
                {isServiceMode ? (
                  <CatalogSelect
                    kind="pause_reason"
                    value={pauseReason}
                    onChange={setPauseReason}
                    pipelineId={deal?.pipelineId || deal?.pipeline?.id}
                    stageId={deal?.stageId}
                    className="h-9 md:h-8 min-w-[200px] flex-1 rounded-lg border-border bg-card text-xs"
                    placeholder="Motivo da espera (ex: Aguardando retorno do cliente / peça)..."
                  />
                ) : (
                  <input
                    type="text"
                    placeholder="Motivo da pausa (opcional, ex: Aguardando aprovação)..."
                    value={pauseReason}
                    onChange={(e) => setPauseReason(e.target.value)}
                    className="h-9 md:h-8 min-w-[200px] flex-1 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                )}
                <button
                  onClick={handleConfirmPause}
                  className="h-9 md:h-8 px-4 rounded-lg bg-primary text-xs font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                >
                  {isServiceMode ? "Confirmar Aguardando" : "Confirmar Pausa"}
                </button>
                <button
                  onClick={() => setShowPausePrompt(false)}
                  className="h-9 md:h-8 px-3 rounded-lg border border-border text-xs text-muted-foreground hover:bg-muted cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* Trilha de Etapas do Funil (recolhida por padrão no mobile < md para economizar ~280px de altura) */}
          {!loading && deal && sortedStages.length > 0 && (() => {
            const currentStageObj =
              sortedStages[currentStageIndex] ||
              sortedStages.find((s) => s.id === deal.stageId) ||
              sortedStages[0];
            const stageOrdinal = currentStageIndex >= 0 ? currentStageIndex + 1 : 1;
            return (
              <div className="mt-2 md:mt-3">
                <button
                  type="button"
                  aria-expanded={isMobileStagesExpanded}
                  onClick={() => setIsMobileStagesExpanded((prev) => !prev)}
                  className="flex md:hidden min-h-10 w-full items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/[0.06] px-3 py-2 text-left text-xs font-bold text-foreground transition-colors hover:bg-primary/10 cursor-pointer"
                >
                  <span className="min-w-0 truncate">
                    <span className="text-muted-foreground font-semibold">Etapa atual: </span>
                    <span className="text-primary font-extrabold">
                      {currentStageObj?.name || "Sem etapa"}
                    </span>{" "}
                    <span className="text-muted-foreground font-semibold tabular-nums">
                      ({stageOrdinal}/{sortedStages.length})
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1 shrink-0 text-[11px] font-bold text-primary">
                    <span>{isMobileStagesExpanded ? "Recolher" : "Etapas"}</span>
                    {isMobileStagesExpanded ? (
                      <ChevronUp className="h-4 w-4 shrink-0" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0" />
                    )}
                  </span>
                </button>

                <div
                  className={`${
                    isMobileStagesExpanded
                      ? "mt-2 block max-h-52 overflow-y-auto rounded-xl border border-border/60 bg-muted/15 p-1.5"
                      : "hidden"
                  } md:block md:mt-0 md:max-h-none md:overflow-visible md:rounded-none md:border-0 md:bg-transparent md:p-0`}
                >
                  <div data-tour="deal.stages" className="crm-stage-track flex items-stretch gap-1 overflow-x-auto pb-1 scrollbar-none">
                    {sortedStages.map((stage, idx) => {
                      const isPassed = idx < currentStageIndex;
                      const isCurrent = stage.id === deal.stageId;
                      const isHiddenStage = stage.isVisible === false;
                      const isDense = sortedStages.length >= 6;
                      return (
                        <SystemTooltip
                          key={stage.id}
                          content={
                            isHiddenStage
                              ? `${stage.name} (Etapa sem visualização — ao mover para cá, você precisará confirmar a transferência)`
                              : stage.name
                          }
                        >
                          <button
                            type="button"
                            onClick={() => {
                              handleStageChange(stage.id);
                              setIsMobileStagesExpanded(false);
                            }}
                            className={`crm-stage flex flex-1 min-w-0 items-center justify-center gap-1 min-h-9 md:min-h-0 ${
                              isDense ? "px-2 py-1.5 text-[11px]" : "px-3 py-2 text-xs"
                            } font-bold transition-all cursor-pointer ${
                              isCurrent
                                ? "bg-primary text-primary-foreground shadow-sm"
                                : isHiddenStage
                                ? "border border-dashed border-amber-500/40 bg-amber-500/5 text-muted-foreground hover:bg-amber-500/10 hover:text-foreground"
                                : isPassed
                                ? "bg-primary/10 text-primary hover:bg-primary/20"
                                : "bg-muted text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {isHiddenStage && <EyeOff className="h-3 w-3 text-amber-500 shrink-0" />}
                            <span className="line-clamp-2 text-center leading-tight break-words min-w-0">
                              {stage.name}
                            </span>
                            {idx < sortedStages.length - 1 && !isDense && (
                              <ChevronRight className="h-3 w-3 opacity-40 shrink-0 ml-0.5" />
                            )}
                          </button>
                        </SystemTooltip>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })()}
        </div>

        {/* Alerta de bloqueio em cards legados sem contato vinculado */}
        {!loading && !loadError && deal && isMissingRequiredContact && (
          <div
            data-testid="deal-missing-contact-lock-banner"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-primary/30 bg-primary/10 px-5 py-2.5 shrink-0"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <Lock className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-foreground">
                  Contato obrigatório pendente — edições bloqueadas neste card
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Esta negociação legada está sem contato cadastrado. Vincule um contato existente ou cadastre um novo para liberar qualquer alteração.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingContactIdForDrawer(null);
                setIsAddContactDrawerOpen(true);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-bold text-primary-foreground shadow-xs hover:opacity-90 transition-opacity cursor-pointer shrink-0"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>Vincular ou cadastrar contato</span>
            </button>
          </div>
        )}

        {/* Corpo Principal: Lado Esquerdo (Dados Comprador) + Lado Direito (Abas) */}
        {loading ? (
          <DealDetailPageSkeleton />
        ) : loadError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-12 text-center">
            <AlertCircle className="h-8 w-8 text-destructive" />
            <p className="text-sm font-semibold text-foreground">{loadError}</p>
            <button type="button" onClick={onClose} className="text-sm font-semibold text-primary hover:underline">Voltar ao CRM</button>
          </div>
        ) : (
          <>
            {/* Barra Mobile (< lg) de navegação entre Resumo & Campos (coluna esquerda) e todas as abas da coluna direita */}
            <div
              ref={mobileNavScrollRef}
              role="tablist"
              aria-label="Seções da negociação"
              className="lg:hidden flex items-center gap-1 overflow-x-auto scrollbar-none border-b border-border bg-card px-2.5 shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mobileSection === "summary"}
                data-active-tab={mobileSection === "summary" ? "true" : undefined}
                onClick={() => setMobileSection("summary")}
                className={`min-h-10 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                  mobileSection === "summary"
                    ? "border-primary text-primary font-bold"
                    : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                }`}
              >
                Resumo &amp; Campos
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mobileSection === "workspace" && activeTab === "history"}
                data-active-tab={mobileSection === "workspace" && activeTab === "history" ? "true" : undefined}
                onClick={() => {
                  setActiveTab("history");
                  setMobileSection("workspace");
                }}
                className={`min-h-10 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                  mobileSection === "workspace" && activeTab === "history"
                    ? "border-primary text-primary font-bold"
                    : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                }`}
              >
                Histórico
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mobileSection === "workspace" && activeTab === "tasks"}
                data-active-tab={mobileSection === "workspace" && activeTab === "tasks" ? "true" : undefined}
                onClick={() => {
                  setActiveTab("tasks");
                  setMobileSection("workspace");
                }}
                className={`min-h-10 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                  mobileSection === "workspace" && activeTab === "tasks"
                    ? "border-primary text-primary font-bold"
                    : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                }`}
              >
                Tarefas &amp; Notas
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mobileSection === "workspace" && activeTab === "products"}
                data-active-tab={mobileSection === "workspace" && activeTab === "products" ? "true" : undefined}
                onClick={() => {
                  setActiveTab("products");
                  setMobileSection("workspace");
                }}
                className={`min-h-10 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                  mobileSection === "workspace" && activeTab === "products"
                    ? "border-primary text-primary font-bold"
                    : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                }`}
              >
                {isServiceMode ? "Equipamento / Peças" : "Produtos & Propostas"}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mobileSection === "workspace" && activeTab === "files"}
                data-active-tab={mobileSection === "workspace" && activeTab === "files" ? "true" : undefined}
                onClick={() => {
                  setActiveTab("files");
                  setMobileSection("workspace");
                }}
                className={`min-h-10 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                  mobileSection === "workspace" && activeTab === "files"
                    ? "border-primary text-primary font-bold"
                    : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                }`}
              >
                Arquivos
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mobileSection === "workspace" && activeTab === "conversations"}
                data-active-tab={mobileSection === "workspace" && activeTab === "conversations" ? "true" : undefined}
                onClick={() => {
                  setActiveTab("conversations");
                  setMobileSection("workspace");
                }}
                className={`min-h-10 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                  mobileSection === "workspace" && activeTab === "conversations"
                    ? "border-primary text-primary font-bold"
                    : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                }`}
              >
                Conversas
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mobileSection === "workspace" && activeTab === "evidence"}
                data-active-tab={mobileSection === "workspace" && activeTab === "evidence" ? "true" : undefined}
                onClick={() => {
                  setActiveTab("evidence");
                  setMobileSection("workspace");
                }}
                className={`min-h-10 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                  mobileSection === "workspace" && activeTab === "evidence"
                    ? "border-primary text-primary font-bold"
                    : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                }`}
              >
                Evidências
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mobileSection === "workspace" && activeTab === "deals"}
                data-active-tab={mobileSection === "workspace" && activeTab === "deals" ? "true" : undefined}
                onClick={() => {
                  setActiveTab("deals");
                  setMobileSection("workspace");
                }}
                className={`inline-flex min-h-10 items-center gap-1.5 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                  mobileSection === "workspace" && activeTab === "deals"
                    ? "border-primary text-primary font-bold"
                    : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                }`}
              >
                <span>{isServiceMode ? "Chamados & Negócios" : "Negociações"}</span>
                {Array.isArray(deal?.contactDeals) && deal.contactDeals.length > 0 && (
                  <span className="rounded-full bg-primary/10 px-1.5 py-0.2 text-[10px] font-bold text-primary">
                    {deal.contactDeals.length}
                  </span>
                )}
              </button>

              {isTecfagTenant && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mobileSection === "workspace" && activeTab === "freight"}
                  data-active-tab={mobileSection === "workspace" && activeTab === "freight" ? "true" : undefined}
                  onClick={() => {
                    setActiveTab("freight");
                    setMobileSection("workspace");
                  }}
                  className={`inline-flex min-h-10 items-center gap-1.5 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                    mobileSection === "workspace" && activeTab === "freight"
                      ? "border-primary text-primary font-bold"
                      : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                  }`}
                >
                  <span>{isServiceMode ? "Frete / Remessa" : "Cotação de Frete"}</span>
                  {freightQuotesCount > 0 && (
                    <span className="rounded-full bg-primary/10 px-1.5 py-0.2 text-[10px] font-bold text-primary">
                      {freightQuotesCount}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setDevFeatureModal("E-mail")}
                className="min-h-10 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 border-transparent text-muted-foreground hover:text-foreground font-medium"
              >
                E-mail
              </button>

              <button
                type="button"
                onClick={() => setDevFeatureModal("Questionários")}
                className="min-h-10 px-3 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 border-transparent text-muted-foreground hover:text-foreground font-medium"
              >
                Questionários
              </button>
            </div>

            <div className="flex flex-1 min-h-0 max-lg:flex-col overflow-hidden">
              {/* Painel Esquerdo: Dados da Negociação, Contatos, Empresa e Campos Personalizados */}
              <div
                className={`crm-deal-sidebar lg:w-80 lg:shrink-0 flex flex-col gap-3 lg:border-r border-border bg-muted/20 p-3.5 sm:p-4 pb-24 lg:pb-6 overflow-y-auto scrollbar-none ${
                  mobileSection === "summary"
                    ? "max-lg:flex max-lg:w-full max-lg:flex-1 max-lg:min-h-0"
                    : "max-lg:hidden"
                }`}
              >
              {/* 1. Card Negociação / Chamado */}
              <div className="crm-side-deal order-1 rounded-sm border border-border bg-card p-3.5 space-y-3 scrollbar-none">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                  {isServiceMode ? "Chamado / Atendimento" : "Negociação"}
                </span>

                <div className="space-y-3 text-xs">
                  {/* Número de Protocolo (modo Pós-Venda / Suporte) */}
                  {isServiceMode && (deal?.protocolNumber || deal?.id) && (
                    <div className="space-y-1">
                      <label className="text-[10px] text-muted-foreground font-semibold block">
                        Protocolo
                      </label>
                      {deal?.protocolNumber ? (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5">
                          <span className="font-mono text-xs font-extrabold text-foreground tracking-tight select-all">
                            #{deal.protocolNumber}
                          </span>
                          <SystemTooltip content="Copiar número de protocolo">
                            <button
                              type="button"
                              aria-label="Copiar número de protocolo"
                              onClick={() => {
                                void navigator.clipboard.writeText(deal.protocolNumber);
                                toast.success(`Protocolo ${deal.protocolNumber} copiado!`);
                              }}
                              className="inline-flex h-7 md:h-6 items-center gap-1 rounded-md border border-border bg-card px-2 text-[10px] font-bold text-muted-foreground hover:border-primary/50 hover:text-primary transition-colors cursor-pointer shrink-0"
                            >
                              <Copy className="h-3 w-3" />
                              <span>Copiar</span>
                            </button>
                          </SystemTooltip>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5">
                          <span className="font-mono text-xs font-semibold text-muted-foreground select-all">
                            #{deal.id.slice(-5).toUpperCase()}
                          </span>
                          <span className="text-[10px] text-muted-foreground/80">
                            Sem protocolo oficial
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Link de origem (para oportunidades comerciais geradas a partir do Pós-Venda) */}
                  {!isServiceMode && deal?.originDeal && (
                    <div className="rounded-lg border border-border bg-muted/30 p-2 space-y-1">
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-muted-foreground">
                        <Headset className="h-3 w-3 text-primary" />
                        Originado do Pós-Venda
                      </span>
                      <AppNavLink
                        href={buildDealRoutePath(deal.originDeal.id, { from: "crm" })}
                        onNavigate={() => handleOpenRelatedDeal(deal.originDeal.id)}
                        className="block w-full truncate text-left text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                      >
                        {deal.originDeal.protocolNumber ? `#${deal.originDeal.protocolNumber} · ` : ""}
                        {deal.originDeal.title}
                      </AppNavLink>
                    </div>
                  )}

                  {/* Nome da Negociação / Assunto do Chamado Editável */}
                  <div className="space-y-1">
                    <label className="text-[10px] text-muted-foreground font-semibold block">
                      {isServiceMode ? "Assunto do chamado" : "Nome"}
                    </label>
                    {isEditingTitle ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          data-tour="deal.core" value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="h-10 md:h-7 flex-1 rounded-lg border border-primary bg-card px-2.5 md:px-2 text-xs font-bold text-foreground focus:outline-none"
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleSaveTitle();
                            if (e.key === "Escape") setIsEditingTitle(false);
                          }}
                        />
                        <button
                          type="button"
                          aria-label="Salvar nome"
                          onClick={handleSaveTitle}
                          className="flex h-10 w-10 md:h-7 md:w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:opacity-90 shrink-0"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label="Cancelar edição de nome"
                          onClick={() => {
                            setEditTitle(deal.title);
                            setIsEditingTitle(false);
                          }}
                          className="flex h-10 w-10 md:h-7 md:w-7 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted shrink-0"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-1 group">
                        <SystemTooltip content={deal?.title || (isServiceMode ? "Chamado" : "Negociação")}>
                          <span className="font-bold text-foreground truncate text-xs cursor-default">
                            {deal?.title}
                          </span>
                        </SystemTooltip>
                        <SystemTooltip content="Editar nome">
                          <button
                            type="button"
                            aria-label="Editar nome"
                            onClick={() => {
                              if (!requireLinkedContactBeforeMutation()) return;
                              setEditTitle(deal?.title || "");
                              setIsEditingTitle(true);
                            }}
                            className="flex h-8 w-8 md:h-6 md:w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground opacity-80 md:opacity-60 group-hover:opacity-100 transition-opacity cursor-pointer shrink-0"
                          >
                            <Edit2 className="h-3.5 w-3.5 md:h-3 md:w-3" />
                          </button>
                        </SystemTooltip>
                      </div>
                    )}
                  </div>

                  {/* Modo Pós-Venda: Prioridade, SLA, Desfecho/Retenção, CSAT e Conversões Geradas */}
                  {isServiceMode ? (
                    <>
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted-foreground font-semibold block">
                          Prioridade Operacional
                        </label>
                        <Select
                          value={deal?.servicePriority || "normal"}
                          onValueChange={(val) =>
                            updateDeal({ servicePriority: val as ServicePriority })
                          }
                        >
                          <SelectTrigger className="h-10 md:h-7 min-h-10 md:min-h-7 w-full text-xs rounded-lg border border-border bg-card px-2.5 md:px-2 font-semibold text-foreground">
                            <SelectValue placeholder="Prioridade" />
                          </SelectTrigger>
                          <SelectContent>
                            {SERVICE_PRIORITY_OPTIONS.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value} className="text-xs font-medium">
                                <span className="inline-flex items-center gap-2">
                                  <span className={`h-2 w-2 rounded-full ${opt.dotClass}`} />
                                  <span>{opt.label}</span>
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-[10px] text-muted-foreground font-semibold block">
                            Prazo SLA
                          </label>
                          {Number(deal?.slaPausedTotalSeconds || 0) > 0 && (
                            <span className="text-[10px] text-muted-foreground font-medium">
                              Pausado: {formatSlaCompactDuration(Number(deal.slaPausedTotalSeconds))}
                            </span>
                          )}
                        </div>
                        <SystemDateTimePicker
                          mode="datetime"
                          value={deal?.slaDueAt || ""}
                          onChange={(val) => updateDeal({ slaDueAt: val || null })}
                          allowClear
                          placeholder="Definir prazo SLA"
                          tooltip="Ajustar prazo de SLA deste chamado"
                        />
                        {serviceSlaSnapshot && serviceSlaSnapshot.state !== "none" && (
                          <p className="text-[10px] text-muted-foreground">
                            {serviceSlaSnapshot.label}
                          </p>
                        )}
                      </div>

                      {(deal?.resolutionOutcome || deal?.isRetentionSaved) && (
                        <div className="rounded-lg border border-border bg-muted/30 p-2.5 space-y-1">
                          <span className="text-[10px] font-bold uppercase text-muted-foreground block">
                            Desfecho da Resolução
                          </span>
                          {deal?.resolutionOutcome && (
                            <p className="text-xs font-semibold text-foreground">
                              {deal.resolutionOutcome}
                            </p>
                          )}
                          {deal?.isRetentionSaved && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                              <ShieldCheck className="h-3 w-3" />
                              Cliente retido / Devolução revertida
                            </span>
                          )}
                        </div>
                      )}

                      {typeof deal?.csatScore === "number" && deal.csatScore >= 1 && (
                        <div className="rounded-lg border border-border bg-muted/30 p-2.5 space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-bold uppercase text-muted-foreground">
                              Avaliação CSAT
                            </span>
                            <span className="inline-flex items-center gap-0.5 text-xs font-extrabold text-foreground">
                              <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-500" />
                              {deal.csatScore}/5
                            </span>
                          </div>
                          {deal.csatComment && (
                            <p className="text-[11px] text-muted-foreground italic">
                              &ldquo;{deal.csatComment}&rdquo;
                            </p>
                          )}
                        </div>
                      )}

                      {/* Oportunidades comerciais geradas a partir deste chamado */}
                      {Array.isArray(deal?.generatedDeals) && deal.generatedDeals.length > 0 && (
                        <div className="rounded-lg border border-border bg-card p-2.5 space-y-1.5">
                          <span className="text-[10px] font-bold uppercase text-muted-foreground block">
                            Oportunidades Comerciais Geradas ({deal.generatedDeals.length})
                          </span>
                          <div className="space-y-1">
                            {deal.generatedDeals.map((gen: any) => (
                              <AppNavLink
                                key={gen.id}
                                href={buildDealRoutePath(gen.id, { from: "crm" })}
                                onNavigate={() => handleOpenRelatedDeal(gen.id)}
                                className="flex w-full items-center justify-between gap-1.5 rounded-md border border-border/60 bg-muted/30 px-2 py-1 text-left text-[11px] font-semibold text-foreground hover:border-primary/40 hover:text-primary transition-colors cursor-pointer"
                              >
                                <span className="truncate">{gen.title}</span>
                                <DealStatusBadge status={gen.status} size="xs" />
                              </AppNavLink>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      {/* Valor Total Editável */}
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted-foreground font-semibold block">Valor total</label>
                        {isEditingValue ? (
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-muted-foreground">R$</span>
                            <input
                              type="text"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              placeholder="0,00"
                              className="h-10 md:h-7 flex-1 rounded-lg border border-primary bg-card px-2.5 md:px-2 text-xs font-extrabold text-foreground focus:outline-none"
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === "Enter") handleSaveValue();
                                if (e.key === "Escape") setIsEditingValue(false);
                              }}
                            />
                            <button
                              type="button"
                              aria-label="Salvar valor"
                              onClick={handleSaveValue}
                              className="flex h-10 w-10 md:h-7 md:w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:opacity-90 shrink-0"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label="Cancelar edição de valor"
                              onClick={() => setIsEditingValue(false)}
                              className="flex h-10 w-10 md:h-7 md:w-7 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted shrink-0"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-1 group">
                            <span className="font-extrabold text-foreground text-xs">
                              {formattedValue}
                            </span>
                            <SystemTooltip content="Editar valor">
                              <button
                                type="button"
                                aria-label="Editar valor"
                                onClick={() => {
                                  if (!requireLinkedContactBeforeMutation()) return;
                                  setEditValue(deal?.value ? String(deal.value).replace(".", ",") : "");
                                  setIsEditingValue(true);
                                }}
                                className="flex h-8 w-8 md:h-6 md:w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground opacity-80 md:opacity-60 group-hover:opacity-100 transition-opacity cursor-pointer shrink-0"
                              >
                                <Edit2 className="h-3.5 w-3.5 md:h-3 md:w-3" />
                              </button>
                            </SystemTooltip>
                          </div>
                        )}
                      </div>

                      {/* Qualificação (1 a 5 estrelas) logo após o valor */}
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted-foreground font-semibold block">Qualificação</label>
                        <div className="flex items-center gap-1 py-0.5">
                          {[1, 2, 3, 4, 5].map((star) => (
                            <Star
                              key={star}
                              onClick={() => updateDeal({ rating: star })}
                              className={`h-4 w-4 cursor-pointer hover:scale-110 transition-transform ${
                                (deal?.rating || 0) >= star
                                  ? "fill-primary text-primary"
                                  : "text-muted-foreground/30"
                              }`}
                            />
                          ))}
                          <span className="text-[11px] text-muted-foreground ml-1.5 font-bold">
                            {deal?.rating ? `${deal.rating}/5` : "Não avaliado"}
                          </span>
                        </div>
                      </div>
                    </>
                  )}

                  {/* Responsável / Técnico Editável */}
                  <div className="space-y-1">
                    <label className="text-[10px] text-muted-foreground font-semibold block">
                      {isServiceMode ? "Técnico Responsável" : "Responsável"}
                    </label>
                    <Select
                      value={deal?.operatorId || deal?.ownerId || "__none__"}
                      onValueChange={(val) => {
                        const nextOpId = val === "__none__" ? null : val;
                        const currentOpId = deal?.operatorId || deal?.ownerId || null;
                        if (nextOpId === currentOpId) return;
                        if (isManualTransferReasonRequired(chatContext?.tenant || deal?.tenantId)) {
                          setPendingOwnerTransfer({
                            targetOperatorId: nextOpId,
                            fromOperatorName:
                              (currentOpId && operatorsMap.get(currentOpId)) || "Sem responsável",
                            toOperatorName:
                              (nextOpId && operatorsMap.get(nextOpId)) || "Sem responsável",
                          });
                          return;
                        }
                        void updateDeal({ operatorId: nextOpId });
                      }}
                    >
                      <SelectTrigger className="h-10 md:h-7 min-h-10 md:min-h-7 w-full text-xs rounded-lg border border-border bg-card px-2.5 md:px-2 font-semibold text-foreground">
                        <SelectValue
                          placeholder={isServiceMode ? "Sem técnico atribuído" : "Sem vendedor atribuído"}
                        />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__" className="text-xs text-muted-foreground">
                          {isServiceMode ? "Sem técnico atribuído" : "Sem vendedor atribuído"}
                        </SelectItem>
                        {Array.from(operatorsMap.entries()).map(([id, name]) => (
                          <SelectItem key={id} value={id} className="text-xs font-medium">
                            {name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Previsão de Fechamento (apenas comercial) */}
                  {!isServiceMode && (
                    <div className="space-y-1">
                      <label className="text-[10px] text-muted-foreground font-semibold block">Previsão de Fechamento</label>
                      <CrmDatePicker
                        value={deal?.expectedCloseDate ? String(deal.expectedCloseDate).substring(0, 10) : null}
                        onChange={(val) => {
                          updateDeal({ expectedCloseDate: val ? new Date(val + "T12:00:00Z").toISOString() : null });
                        }}
                        placeholder="Sem previsão definida"
                        tooltipText="Definir previsão de fechamento no calendário"
                      />
                    </div>
                  )}

                  {/* Data de Fechamento / Finalização Real (editável por administradores) */}
                  {(deal?.status === "won" || deal?.status === "lost" || Boolean(deal?.closedAt)) &&
                    chatContext?.sessionRole === "admin" && (
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted-foreground font-semibold block">
                          {isServiceMode ? "Data de Finalização" : "Data de Fechamento"}
                        </label>
                        <CrmDatePicker
                          value={formatDateKeySaoPaulo(deal?.closedAt)}
                          onChange={(val) => {
                            if (!val) return;
                            updateDeal({
                              closedAt: val,
                              closedAtExplicit: true,
                            });
                          }}
                          allowClear={false}
                          allowFuture={false}
                          footerPrefix={isServiceMode ? "Finalização:" : "Fechamento:"}
                          placeholder={isServiceMode ? "Selecionar data de finalização" : "Selecionar data de fechamento"}
                          tooltipText="Ajustar data real de encerramento (somente administradores)"
                        />
                      </div>
                    )}

                  {/* Origem / Canal */}
                  <div className="space-y-1">
                    <label className="text-[10px] text-muted-foreground font-semibold block">
                      {isServiceMode ? "Canal de Abertura" : "Fonte"}
                    </label>
                    <CatalogSelect kind="source" value={deal?.source || ""} onChange={(val) => updateDeal({ source: val })} className="w-full h-10 md:h-7 min-h-10 md:min-h-7 rounded-lg border-border bg-card px-2.5 md:px-2 text-xs" />
                  </div>

                  {/* Campanha (apenas comercial) */}
                  {!isServiceMode && (
                    <div className="space-y-1">
                      <label className="text-[10px] text-muted-foreground font-semibold block">Campanha</label>
                      <CatalogSelect kind="campaign" value={deal?.campaign || ""} onChange={(val) => updateDeal({ campaign: val })} className="w-full h-10 md:h-7 min-h-10 md:min-h-7 rounded-lg border-border bg-card px-2.5 md:px-2 text-xs" />
                    </div>
                  )}

                  {/* Datas do Sistema */}
                  <div className="pt-2 border-t border-border/60 space-y-1 text-[10px] text-muted-foreground">
                    <div className="flex items-center justify-between">
                      <span>Criado em:</span>
                      <span className="font-semibold text-foreground">
                        {deal?.createdAt
                          ? new Date(deal.createdAt).toLocaleDateString("pt-BR", {
                              day: "2-digit",
                              month: "2-digit",
                              year: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : "-"}
                      </span>
                    </div>
                    {deal?.closedAt && (
                      <div className="flex items-center justify-between">
                        <span>Fechado em:</span>
                        <span className="font-semibold text-foreground">
                          {new Date(deal.closedAt).toLocaleDateString("pt-BR", {
                            day: "2-digit",
                            month: "2-digit",
                            year: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <span>Atualizado em:</span>
                      <span className="font-semibold text-foreground">
                        {deal?.updatedAt
                          ? new Date(deal.updatedAt).toLocaleDateString("pt-BR", {
                              day: "2-digit",
                              month: "2-digit",
                              year: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : "-"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* 2. Card Contatos Participantes */}
              <div
                data-tour="deal.participant-chats"
                className={`crm-side-contacts rounded-sm border p-3.5 space-y-2.5 ${
                  isMissingRequiredContact
                    ? "order-first border-primary/50 bg-primary/5 ring-1 ring-primary/20"
                    : "order-2 border-border bg-card"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`text-[10px] font-bold uppercase tracking-wider block ${
                      isMissingRequiredContact ? "text-primary" : "text-muted-foreground"
                    }`}
                  >
                    Contatos ({deal?.contacts?.length || 0}){isMissingRequiredContact ? " *" : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingContactIdForDrawer(null);
                      setIsAddContactDrawerOpen(true);
                    }}
                    className="min-h-8 md:min-h-0 px-2 md:px-0 -mr-2 md:mr-0 rounded-md text-[11px] md:text-[10px] font-semibold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5 md:h-3 md:w-3" />
                    <span>Adicionar</span>
                  </button>
                </div>

                {deal?.contacts && deal.contacts.length > 0 ? (
                  deal.contacts.map((c: any) => {
                    const contactPhonesList =
                      Array.isArray(c.contact?.phones) && c.contact.phones.length > 0
                        ? c.contact.phones
                        : c.contact?.phone
                          ? [
                              {
                                id: null,
                                phone: c.contact.phone,
                                type: "commercial" as const,
                                label: null,
                                isPrimary: true,
                              },
                            ]
                          : [];
                    const hasMultiplePhones = contactPhonesList.length > 1;
                    const singlePhone = contactPhonesList[0] || null;
                    return (
                      <div key={c.id} className="rounded-sm bg-muted/40 p-2 text-xs space-y-1.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="font-bold text-foreground truncate">{c.contact?.name || "Contato"}</div>
                          <div className="flex items-center gap-1 shrink-0">
                            {!hasMultiplePhones && singlePhone?.phone && (
                              <>
                                {/* Ligar via VigosPhone */}
                                <SystemTooltip
                                  content={`Ligar via VigosPhone (${formatVigosPhoneNumber(singlePhone.phone) || formatContactPhone(singlePhone.phone)})`}
                                >
                                  <a
                                    href={getVigosPhoneLink(singlePhone.phone)}
                                    className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer"
                                  >
                                    <PhoneCall className="h-3.5 w-3.5" />
                                  </a>
                                </SystemTooltip>

                                {/* Abrir Chat Principal */}
                                <SystemTooltip content="Abrir conversa no Chat">
                                  <AppNavLink
                                    href={buildChatRoutePath(
                                      (singlePhone.phone || "").replace(/\D/g, "") || `contact:${c.contactId}`,
                                    )}
                                    onNavigate={() =>
                                      handleOpenChatForContact(c.contactId, {
                                        contactPhoneId: singlePhone.id,
                                        phone: singlePhone.phone,
                                      })
                                    }
                                    disabled={Boolean(openingChatContactId?.startsWith(c.contactId))}
                                    className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer aria-disabled:opacity-50"
                                  >
                                    {openingChatContactId?.startsWith(c.contactId) ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                                    ) : (
                                      <MessageSquare className="h-3.5 w-3.5" />
                                    )}
                                  </AppNavLink>
                                </SystemTooltip>

                                {/* Abrir Mini Chat */}
                                <SystemTooltip content="Abrir no Mini Chat">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleOpenMiniChatForContact(
                                        c.contactId,
                                        c.contact?.name,
                                        singlePhone.phone,
                                        singlePhone.id,
                                      )
                                    }
                                    disabled={Boolean(openingChatContactId?.startsWith(c.contactId))}
                                    className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    <MessageCircle className="h-3.5 w-3.5" />
                                  </button>
                                </SystemTooltip>
                              </>
                            )}

                            {/* Editar Contato */}
                            <SystemTooltip content="Editar dados e números deste contato">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingContactIdForDrawer(c.contactId);
                                  setIsAddContactDrawerOpen(true);
                                }}
                                className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            </SystemTooltip>

                            {/* Remover participante */}
                            <SystemTooltip
                              content={
                                (deal?.contacts?.length || 0) <= 1
                                  ? "Toda negociação precisa manter ao menos 1 contato vinculado"
                                  : "Desvincular participante da negociação"
                              }
                            >
                              <button
                                type="button"
                                onClick={() => handleRemoveParticipant(c.contactId)}
                                disabled={(deal?.contacts?.length || 0) <= 1}
                                className={`p-0.5 rounded-sm transition-colors ${
                                  (deal?.contacts?.length || 0) <= 1
                                    ? "text-muted-foreground/30 cursor-not-allowed"
                                    : "text-muted-foreground hover:text-rose-500 cursor-pointer"
                                }`}
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </SystemTooltip>
                          </div>
                        </div>

                        {contactPhonesList.length > 0 && (
                          <div className="space-y-1">
                            {contactPhonesList.map((p: any, pIdx: number) => {
                              const phoneLoadingKey = p.id
                                ? `${c.contactId}:${p.id}`
                                : `${c.contactId}:${p.phone}`;
                              const isOpeningThisPhone =
                                openingChatContactId === phoneLoadingKey ||
                                openingChatContactId === c.contactId;
                              return (
                                <div
                                  key={p.id || `${p.phone}-${pIdx}`}
                                  className={`flex items-center justify-between gap-1.5 ${
                                    hasMultiplePhones
                                      ? "rounded-md border border-border/50 bg-card/60 px-2 py-1"
                                      : ""
                                  }`}
                                >
                                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                    <span className="text-[11px] text-muted-foreground font-mono">
                                      {formatContactPhone(p.phone)}
                                    </span>
                                    <ContactPhoneTypeBadge
                                      type={p.type}
                                      label={p.label}
                                      isPrimary={p.isPrimary && hasMultiplePhones}
                                      compact
                                    />
                                  </div>
                                  {hasMultiplePhones && (
                                    <div className="flex items-center gap-0.5 shrink-0">
                                      <SystemTooltip
                                        content={`Ligar via VigosPhone (${formatVigosPhoneNumber(p.phone) || formatContactPhone(p.phone)})`}
                                      >
                                        <a
                                          href={getVigosPhoneLink(p.phone)}
                                          className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer"
                                        >
                                          <PhoneCall className="h-3 w-3" />
                                        </a>
                                      </SystemTooltip>
                                      <SystemTooltip content={`Abrir atendimento separado no Chat (${formatContactPhone(p.phone)})`}>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleOpenChatForContact(c.contactId, {
                                              contactPhoneId: p.id,
                                              phone: p.phone,
                                            })
                                          }
                                          disabled={isOpeningThisPhone}
                                          className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
                                        >
                                          {isOpeningThisPhone ? (
                                            <Loader2 className="h-3 w-3 animate-spin text-primary" />
                                          ) : (
                                            <MessageSquare className="h-3 w-3" />
                                          )}
                                        </button>
                                      </SystemTooltip>
                                      <SystemTooltip content={`Abrir atendimento separado no Mini Chat (${formatContactPhone(p.phone)})`}>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleOpenMiniChatForContact(
                                              c.contactId,
                                              c.contact?.name,
                                              p.phone,
                                              p.id,
                                            )
                                          }
                                          disabled={isOpeningThisPhone}
                                          className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
                                        >
                                          <MessageCircle className="h-3 w-3" />
                                        </button>
                                      </SystemTooltip>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {c.contact?.email && (
                          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground min-w-0">
                            <Mail className="h-3 w-3 shrink-0" />
                            <span className="break-all">{c.contact.email}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between pt-1">
                          <span className="rounded-sm bg-primary/10 px-1.5 py-0.5 text-[9px] font-bold text-primary uppercase">
                            {formatContactRoleLabel(c.role)}
                          </span>
                          {c.isPrimary ? (
                            <span className="rounded-sm bg-muted px-1.5 py-0.5 text-[9px] font-bold text-foreground">
                              Principal
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleSetPrimaryParticipant(c.contactId)}
                              className="text-[9px] text-muted-foreground hover:text-primary hover:underline cursor-pointer"
                            >
                              Tornar principal
                            </button>
                          )}
                        </div>
                        <ContactCustomFieldsCard
                          contactId={c.contactId}
                          dealId={deal?.id}
                          onSaved={() => void loadDealDetail(true, true)}
                        />
                      </div>
                    );
                  })
                ) : (
                  <div className="space-y-2 pt-0.5">
                    <p className="text-[11px] text-foreground/80 leading-relaxed">
                      Nenhum contato vinculado. Vincule ou cadastre um contato para liberar edições neste card.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingContactIdForDrawer(null);
                        setIsAddContactDrawerOpen(true);
                      }}
                      className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-bold text-primary-foreground hover:opacity-90 transition-opacity cursor-pointer"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      <span>Vincular contato obrigatório</span>
                    </button>
                  </div>
                )}
              </div>

              {/* 3. Card da Empresa */}
              <div data-tour="deal.account" className="crm-side-account order-3 rounded-sm border border-border bg-card p-3.5 space-y-3 scrollbar-none">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                    Empresa
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (!requireLinkedContactBeforeMutation()) return;
                      setLinkAccountDrawerMode("search");
                      setIsLinkAccountDrawerOpen(true);
                    }}
                    className="min-h-8 md:min-h-0 px-2 md:px-0 -mr-2 md:mr-0 rounded-md text-[11px] md:text-[10px] font-semibold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    {deal?.account ? (
                      <>
                        <Pencil className="h-3 w-3" />
                        <span>Alterar</span>
                      </>
                    ) : (
                      <>
                        <Plus className="h-3 w-3" />
                        <span>Adicionar</span>
                      </>
                    )}
                  </button>
                </div>

                {deal?.account ? (
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        {deal.account.type === "company" ? (
                          <Building2 className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                        ) : (
                          <User className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0 flex-1">
                          <SystemTooltip content="Ver ficha completa do cliente">
                            <button
                              type="button"
                              onClick={() => setIsAccountDetailOpen(true)}
                              style={getAccountNameScaleStyle(deal.account.name)}
                              className="font-bold text-primary hover:underline block text-left break-words max-w-full"
                            >
                              {deal.account.name}
                            </button>
                          </SystemTooltip>
                          <span className="text-[10px] text-muted-foreground block mt-0.5">
                            {deal.account.type === "company" ? "Pessoa Jurídica (PJ)" : "Pessoa Física (PF)"}
                          </span>
                        </div>
                      </div>
                      <SystemTooltip content="Abrir ficha cadastral do cliente">
                        <button
                          type="button"
                          onClick={() => setIsAccountDetailOpen(true)}
                          className="p-1 text-muted-foreground hover:text-primary rounded-md transition-colors shrink-0 self-start cursor-pointer"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      </SystemTooltip>
                    </div>

                    {deal.account.tradeName && (
                      <p className="text-[11px] text-muted-foreground truncate">
                        Nome Fantasia: <span className="text-foreground">{deal.account.tradeName}</span>
                      </p>
                    )}
                    {deal.account.segment && <p className="truncate text-[11px] text-muted-foreground">Segmento: <span className="text-foreground">{deal.account.segment}</span></p>}

                    {deal.account.document && (
                      <div className="text-[11px] text-muted-foreground">
                        {deal.account.type === "company" || deal.account.document.length === 14 ? "CNPJ" : "CPF"}:{" "}
                        <span className="font-semibold text-foreground font-mono">
                          {deal.account.document.length === 14
                            ? deal.account.document.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5")
                            : deal.account.document.length === 11
                            ? deal.account.document.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4")
                            : deal.account.document}
                        </span>
                      </div>
                    )}

                    {deal.account.phone && (
                      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        <Phone className="h-3 w-3 shrink-0" />
                        <span>{deal.account.phone}</span>
                      </div>
                    )}

                    {deal.account.email && (
                      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground truncate">
                        <Mail className="h-3 w-3 shrink-0" />
                        <span className="truncate">{deal.account.email}</span>
                      </div>
                    )}

                    {deal.account.address && (deal.account.address.city || deal.account.address.state) && (
                      <div className="text-[11px] text-muted-foreground">
                        {deal.account.address.city}{deal.account.address.state ? ` - ${deal.account.address.state}` : ""}
                      </div>
                    )}
                    <CustomFieldsSummary entity="company" values={deal.account.customFields || {}} />
                  </div>
                ) : (
                  <div className="py-1">
                    <div className="text-xs text-muted-foreground/60 italic">
                      Nenhum cliente ou empresa vinculado.
                    </div>
                  </div>
                )}
              </div>

              {/* 4. Card Exclusivo de Campos Personalizados (Auto-save) */}
              <div data-tour="deal.custom-fields" className="crm-side-custom-fields order-4 rounded-sm border border-border bg-card p-3.5 space-y-3 scrollbar-none">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                    Campos Personalizados
                  </span>
                  {savingDealCustomFields ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground">
                      <Loader2 className="h-2.5 w-2.5 animate-spin text-primary" />
                      Salvando...
                    </span>
                  ) : savedDealCustomFields ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-primary">
                      <Check className="h-2.5 w-2.5" />
                      Salvo
                    </span>
                  ) : null}
                </div>

                <CustomFieldsEditor
                  entity="deal"
                  pipelineId={deal?.pipelineId || deal?.pipeline?.id}
                  values={customFieldDraft}
                  onChange={handleDealCustomFieldsChange}
                  hideTitle
                />
              </div>
            </div>

            {/* Painel Direito: Próximas Tarefas (Topo) + Abas Compactas + Conteúdo */}
            <div
              className={`flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-background ${
                mobileSection === "workspace" ? "max-lg:flex max-lg:w-full" : "max-lg:hidden"
              }`}
            >
              {/* Bloco de Próximas Tarefas no topo da coluna direita (até 3 tarefas) */}
              {!loading && deal && (() => {
                const upcomingTasks = (
                  Array.isArray(deal.nextTasks) && deal.nextTasks.length > 0
                    ? deal.nextTasks
                    : deal.nextTask
                    ? [deal.nextTask]
                    : []
                ).slice(0, 3);

                return (
                  <div className="p-3 sm:p-4 border-b border-border/60 bg-card shrink-0 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <h3 className="text-xs font-bold text-foreground">
                          Próximas tarefas
                          {upcomingTasks.length > 1 ? ` (${upcomingTasks.length})` : ""}
                        </h3>
                      </div>
                      {upcomingTasks.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!requireLinkedContactBeforeMutation()) return;
                            setEditingDealTask(null);
                            setIsCreateTaskModalOpen(true);
                          }}
                          className="inline-flex min-h-8 md:min-h-0 items-center gap-1 text-xs font-semibold text-primary hover:underline cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>Nova tarefa</span>
                        </button>
                      )}
                    </div>

                    {upcomingTasks.length > 0 ? (
                      <div className="space-y-2">
                        {upcomingTasks.map((taskItem: any) => {
                          const taskTypeMeta = getTaskTypeMeta(taskItem.type);
                          const TaskIcon = taskTypeMeta.icon;
                          return (
                            <div
                              key={taskItem.id}
                              className="rounded-xl border border-border bg-card p-3 shadow-2xs flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-4 transition-all"
                            >
                              {/* Left: Tipo + Assunto + Descrição */}
                              <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
                                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/80 mt-0.5">
                                  <TaskIcon className="h-4 w-4" />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-xs font-extrabold text-foreground shrink-0">
                                      {taskTypeMeta.label}
                                    </span>
                                    <span className="text-xs font-bold text-foreground truncate">
                                      {taskItem.title}
                                    </span>
                                  </div>
                                  {taskItem.description && (
                                    <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-1 leading-relaxed">
                                      {taskItem.description}
                                    </p>
                                  )}
                                </div>
                              </div>

                              {/* Right: Badge ATRASADA/VENCE HOJE/NO PRAZO + Data/Hora + Ações */}
                              <div className="flex items-center justify-between sm:justify-end gap-3 w-full sm:w-auto shrink-0">
                                <div className="text-left sm:text-right">
                                  <div>
                                    <span
                                      className={`inline-block rounded px-2 py-0.5 text-[9px] font-black uppercase tracking-wider ${
                                        taskItem.isOverdue
                                          ? "bg-primary text-primary-foreground"
                                          : taskItem.isToday
                                          ? "bg-primary/15 text-primary border border-primary/25"
                                          : "bg-muted text-muted-foreground"
                                      }`}
                                    >
                                      {taskItem.isOverdue
                                        ? "ATRASADA"
                                        : taskItem.isToday
                                        ? "VENCE HOJE"
                                        : taskItem.hasNoDueDate
                                        ? "SEM PRAZO"
                                        : "NO PRAZO"}
                                    </span>
                                  </div>
                                  {taskItem.dueDate && (
                                    <span className="text-[11px] font-medium text-muted-foreground block mt-0.5">
                                      {new Date(taskItem.dueDate).toLocaleDateString("pt-BR", {
                                        day: "2-digit",
                                        month: "2-digit",
                                        year: "numeric",
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })}
                                    </span>
                                  )}
                                </div>

                                <div className="flex items-center gap-1.5 sm:gap-1 shrink-0">
                                  <SystemTooltip content="Editar tarefa">
                                    <button
                                      type="button"
                                      aria-label="Editar tarefa"
                                      onClick={() => handleOpenEditDealActivity(taskItem)}
                                      className="flex h-9 w-9 md:h-8 md:w-8 items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors cursor-pointer"
                                    >
                                      <Pencil className="h-4 w-4" />
                                    </button>
                                  </SystemTooltip>

                                  <SystemTooltip content="Reagendar prazo da tarefa">
                                    <button
                                      type="button"
                                      aria-label="Reagendar prazo da tarefa"
                                      onClick={() => {
                                        if (!requireLinkedContactBeforeMutation()) return;
                                        setReschedulingActivityId(taskItem.id);
                                        setRescheduleDueDate(taskItem.dueDate ? taskItem.dueDate.slice(0, 16) : "");
                                        setActiveTab("tasks");
                                        setMobileSection("workspace");
                                        setTasksSubTab("pending");
                                      }}
                                      className="flex h-9 w-9 md:h-8 md:w-8 items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors cursor-pointer"
                                    >
                                      <Clock className="h-4 w-4" />
                                    </button>
                                  </SystemTooltip>

                                  <SystemTooltip content="Concluir tarefa">
                                    <button
                                      type="button"
                                      aria-label="Concluir tarefa"
                                      onClick={() => handleCompleteActivity(taskItem.id)}
                                      className="h-9 w-9 md:h-8 md:w-8 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground flex items-center justify-center transition-colors shadow-xs cursor-pointer"
                                    >
                                      <Check className="h-4 w-4 stroke-[2.5]" />
                                    </button>
                                  </SystemTooltip>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 sm:gap-4 rounded-xl border border-border/80 bg-card p-3 sm:p-3.5 shadow-2xs">
                        <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                          <img
                            src="/illustrations/empty-tasks-v2.png"
                            alt="Sem tarefas pendentes"
                            className="hidden sm:block h-14 sm:h-16 w-auto object-contain shrink-0"
                          />
                          <span className="text-xs font-medium text-foreground">
                            {isServiceMode
                              ? "Não existem tarefas pendentes para este Chamado"
                              : "Não existem tarefas pendentes para essa Negociação"}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (!requireLinkedContactBeforeMutation()) return;
                            setEditingDealTask(null);
                            setIsCreateTaskModalOpen(true);
                          }}
                          className="flex min-h-9 md:min-h-0 items-center gap-1.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground px-3.5 py-1.5 text-xs font-semibold shadow-xs transition-colors cursor-pointer shrink-0"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>Criar tarefa</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Barra de Abas Compactas (Desktop >= lg; no mobile < lg a barra superior unificada já exibe todas as abas) */}
              <div data-tour="deal.task-tabs" className="crm-deal-tabs hidden lg:flex overflow-x-auto scrollbar-none border-b border-border bg-card px-4 shrink-0 gap-1">
                <AppNavLink
                  href={buildTabHref("history")}
                  data-tour="deal.history"
                  onNavigate={() => setActiveTab("history")}
                  className={`px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${
                    activeTab === "history"
                      ? "border-primary text-primary font-bold"
                      : "border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                  }`}
                >
                  Histórico
                </AppNavLink>
                <SystemTooltip content="Em desenvolvimento">
                  <button
                    type="button"
                    onClick={() => setDevFeatureModal("E-mail")}
                    className="px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                  >
                    E-mail
                  </button>
                </SystemTooltip>
                <AppNavLink
                  href={buildTabHref("tasks")}
                  onNavigate={() => setActiveTab("tasks")}
                  className={`px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${
                    activeTab === "tasks"
                      ? "border-primary text-primary font-bold"
                      : "border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                  }`}
                >
                  Tarefas & Notas
                </AppNavLink>
                <SystemTooltip content="Em desenvolvimento">
                  <button
                    type="button"
                    onClick={() => setDevFeatureModal("Questionários")}
                    className="px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                  >
                    Questionários
                  </button>
                </SystemTooltip>
                <AppNavLink
                  href={buildTabHref("products")}
                  data-tour="deal.products-items"
                  onNavigate={() => setActiveTab("products")}
                  className={`px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${
                    activeTab === "products"
                      ? "border-primary text-primary font-bold"
                      : "border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                  }`}
                >
                  {isServiceMode ? "Equipamento / Peças" : "Produtos"}
                </AppNavLink>
                <AppNavLink
                  href={buildTabHref("files")}
                  data-tour="deal.files"
                  onNavigate={() => setActiveTab("files")}
                  className={`px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${
                    activeTab === "files"
                      ? "border-primary text-primary font-bold"
                      : "border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                  }`}
                >
                  Arquivos
                </AppNavLink>
                <AppNavLink
                  href={buildTabHref("conversations")}
                  data-tour="deal.conversations"
                  onNavigate={() => setActiveTab("conversations")}
                  className={`px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${
                    activeTab === "conversations"
                      ? "border-primary text-primary font-bold"
                      : "border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                  }`}
                >
                  Conversas
                </AppNavLink>
                <AppNavLink
                  href={buildTabHref("evidence")}
                  data-tour="deal.evidence"
                  onNavigate={() => setActiveTab("evidence")}
                  className={`px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${
                    activeTab === "evidence"
                      ? "border-primary text-primary font-bold"
                      : "border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                  }`}
                >
                  Evidências
                </AppNavLink>
                <AppNavLink
                  href={buildTabHref("deals")}
                  onNavigate={() => setActiveTab("deals")}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${
                    activeTab === "deals"
                      ? "border-primary text-primary font-bold"
                      : "border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                  }`}
                >
                  <span>{isServiceMode ? "Chamados & Negócios" : "Negociações"}</span>
                  {Array.isArray(deal?.contactDeals) && deal.contactDeals.length > 0 && (
                    <span className="rounded-full bg-primary/10 px-1.5 py-0.2 text-[10px] font-bold text-primary">
                      {deal.contactDeals.length}
                    </span>
                  )}
                </AppNavLink>
                {isTecfagTenant && (
                  <SystemTooltip
                    content={
                      isServiceMode
                        ? "Cotar frete ou logística reversa / remessa de garantia na Intelipost"
                        : "Cotar frete na Intelipost informando os dados da máquina e o endereço de entrega"
                    }
                  >
                    <AppNavLink
                      href={buildTabHref("freight")}
                      onNavigate={() => setActiveTab("freight")}
                      className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${
                        activeTab === "freight"
                          ? "border-primary text-primary font-bold"
                          : "border-transparent text-muted-foreground hover:text-foreground hover:border-border font-medium"
                      }`}
                    >
                      <span>{isServiceMode ? "Frete / Remessa" : "Cotação de Frete"}</span>
                      {freightQuotesCount > 0 && (
                        <span className="rounded-full bg-primary/10 px-1.5 py-0.2 text-[10px] font-bold text-primary">
                          {freightQuotesCount}
                        </span>
                      )}
                    </AppNavLink>
                  </SystemTooltip>
                )}
              </div>

              {/* Conteúdo da Aba */}
              <div key={activeTab} className="crm-deal-tab-content flex-1 min-h-0 p-3.5 sm:p-5 pb-24 lg:pb-6 overflow-y-auto scrollbar-none ui-tab-enter">
                {/* ABA COTAÇÃO DE FRETE INTELIPOST (TECFAG) */}
                {activeTab === "freight" && isTecfagTenant && (
                  <DealFreightQuoteTab
                    dealId={deal?.id || dealId || ""}
                    deal={deal}
                    catalogProducts={catalogProducts}
                    onQuotesCountChange={setFreightQuotesCount}
                    onQuoteSavedToTimeline={() => {
                      if (dealId) {
                        invalidateDealCache(dealId);
                        void loadDealDetail(true);
                      }
                    }}
                  />
                )}

                {/* ABA NEGOCIAÇÕES VINCULADAS AO CONTATO */}
                {activeTab === "deals" && (
                  <div className="space-y-4 animate-in fade-in-50 duration-200 slide-in-from-bottom-1">
                    <ContactDealsList
                      deals={deal?.contactDeals || []}
                      currentDealId={deal?.id || dealId || ""}
                      contactName={
                        deal?.contacts?.[0]?.contact?.name ||
                        deal?.contacts?.[0]?.name ||
                        undefined
                      }
                      onOpenDeal={handleOpenRelatedDeal}
                    />
                  </div>
                )}

                {/* ABA 1: TAREFAS & NOTAS */}
                {activeTab === "tasks" && (
                  <div className="space-y-6 animate-in fade-in-50 duration-200 slide-in-from-bottom-1">
                    {/* Sub-abas de Atividades e Notas */}
                    {(() => {
                      const allActivities = deal?.activities || [];
                      const pendingTasks = allActivities.filter((a: any) => a.status === "pending" && a.type !== "note");
                      const completedTasks = allActivities.filter((a: any) => a.status === "completed" && a.type !== "note");
                      const cancelledTasks = allActivities.filter((a: any) => a.status === "cancelled" && a.type !== "note");
                      const notesList = allActivities
                        .filter((a: any) => a.type === "note")
                        .sort((a: any, b: any) => {
                          const aPinned = a.isPinned ? 1 : 0;
                          const bPinned = b.isPinned ? 1 : 0;
                          if (aPinned !== bPinned) return bPinned - aPinned;
                          if (aPinned && bPinned) {
                            const aPinTime = a.pinnedAt ? new Date(a.pinnedAt).getTime() : 0;
                            const bPinTime = b.pinnedAt ? new Date(b.pinnedAt).getTime() : 0;
                            if (aPinTime !== bPinTime) return bPinTime - aPinTime;
                          }
                          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
                        });

                      const displayedList =
                        tasksSubTab === "pending"
                          ? pendingTasks
                          : tasksSubTab === "completed"
                          ? completedTasks
                          : tasksSubTab === "cancelled"
                          ? cancelledTasks
                          : notesList;

                      return (
                        <div className="space-y-4">
                          {/* Botões de Filtro / Sub-abas */}
                          <div className="flex items-center justify-between border-b border-border/60 pb-2 flex-wrap gap-2">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => setTasksSubTab("pending")}
                                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                                  tasksSubTab === "pending"
                                    ? "bg-primary text-primary-foreground shadow-xs"
                                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                }`}
                              >
                                <span>Pendentes</span>
                                <span className="rounded-full bg-primary-foreground/20 px-1.5 py-0.2 text-[10px]">
                                  {pendingTasks.length}
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => setTasksSubTab("completed")}
                                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                                  tasksSubTab === "completed"
                                    ? "bg-primary text-primary-foreground shadow-xs"
                                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                }`}
                              >
                                <span>Concluídas</span>
                                <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px]">
                                  {completedTasks.length}
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => setTasksSubTab("cancelled")}
                                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                                  tasksSubTab === "cancelled"
                                    ? "bg-primary text-primary-foreground shadow-xs"
                                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                }`}
                              >
                                <span>Canceladas</span>
                                <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px]">
                                  {cancelledTasks.length}
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => setTasksSubTab("notes")}
                                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                                  tasksSubTab === "notes"
                                    ? "bg-primary text-primary-foreground shadow-xs"
                                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                }`}
                              >
                                <span>Notas Comerciais</span>
                                <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px]">
                                  {notesList.length}
                                </span>
                              </button>
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                if (!requireLinkedContactBeforeMutation()) return;
                                setEditingDealTask(null);
                                setIsCreateTaskModalOpen(true);
                              }}
                              className="flex items-center gap-1.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground px-3 py-1.5 text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              <span>Criar tarefa</span>
                            </button>
                          </div>

                          {/* Lista Filtrada */}
                          <div className="space-y-2.5">
                            {displayedList.length > 0 ? (
                              displayedList.map((act: any) => {
                                const isNote = act.type === "note";
                                const isPending = act.status === "pending";
                                const isCompleted = act.status === "completed";
                                const isCancelled = act.status === "cancelled";

                                const due = act.dueDate ? new Date(act.dueDate) : null;
                                const now = new Date();
                                const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
                                const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
                                const isOverdue = due ? due.getTime() < now.getTime() : false;
                                const isToday = due ? due >= startOfToday && due <= endOfToday : false;

                                return (
                                  <div
                                    key={act.id}
                                    className={`rounded-xl border p-3.5 shadow-xs transition-colors space-y-2 ${
                                      isNote && act.isPinned
                                        ? "border-primary/40 bg-primary/[0.04]"
                                        : isNote
                                        ? "border-border bg-muted/20"
                                        : isCompleted
                                        ? "border-border/60 bg-muted/10 opacity-80"
                                        : isCancelled
                                        ? "border-border/40 bg-muted/10 opacity-60 line-through"
                                        : isOverdue
                                        ? "border-rose-500/30 bg-rose-500/5"
                                        : isToday
                                        ? "border-primary/30 bg-primary/5"
                                        : "border-border/80 bg-card"
                                    }`}
                                  >
                                    <div className="flex items-start justify-between gap-3">
                                      <div className="flex-1 min-w-0 space-y-1">
                                        <div className="flex items-center gap-2 flex-wrap">
                                          <span className="font-bold text-xs text-foreground">{act.title}</span>
                                          <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] text-muted-foreground uppercase font-semibold">
                                            {getTaskTypeMeta(act.type).label}
                                          </span>

                                          {/* Status temporal para pendentes */}
                                          {isPending && !isNote && (
                                            <span
                                              className={`rounded px-1.5 py-0.5 text-[9px] font-extrabold uppercase ${
                                                isOverdue
                                                  ? "bg-rose-600 text-white"
                                                  : isToday
                                                  ? "bg-primary/10 text-primary"
                                                  : act.dueDate
                                                  ? "bg-primary/10 text-primary"
                                                  : "bg-muted text-muted-foreground"
                                              }`}
                                            >
                                              {isOverdue ? "Atrasada" : isToday ? "Hoje" : act.dueDate ? "No Prazo" : "Sem Prazo"}
                                            </span>
                                          )}

                                          {/* Selo de Nota Comercial */}
                                          {isNote && (
                                            <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] font-extrabold uppercase text-muted-foreground">
                                              Histórico Registrado
                                            </span>
                                          )}

                                          {isNote && act.isPinned && (
                                            <span className="inline-flex items-center gap-1 rounded bg-primary/10 border border-primary/20 px-1.5 py-0.5 text-[9px] font-extrabold uppercase text-primary">
                                              <Pin className="h-2.5 w-2.5 fill-current" />
                                              <span>Fixada</span>
                                            </span>
                                          )}
                                        </div>

                                        {isNote ? (
                                          editingNoteId === act.id ? (
                                            renderInlineNoteEditEditor(act.id, act.editHistory)
                                          ) : (
                                            (act.description || act.title || (Array.isArray(act.editHistory) && act.editHistory.length > 0)) && (
                                              <div className="text-xs text-foreground leading-relaxed break-words">
                                                {(act.description || act.title)
                                                  ? renderMarkdownContent(act.description || act.title)
                                                  : null}
                                                {renderNoteEditHistory(act.editHistory)}
                                              </div>
                                            )
                                          )
                                        ) : (
                                          <>
                                            {act.description && (
                                              <p className="text-xs text-muted-foreground whitespace-pre-wrap">{act.description}</p>
                                            )}
                                            {act.completionNote && (
                                              <div className="mt-1.5 rounded-lg border border-primary/20 bg-primary/[0.04] px-2.5 py-2 text-xs text-foreground leading-relaxed break-words">
                                                <span className="block text-[10px] font-bold uppercase tracking-wider text-primary mb-0.5">
                                                  Observação na conclusão
                                                </span>
                                                <div className="whitespace-pre-wrap">{act.completionNote}</div>
                                              </div>
                                            )}
                                          </>
                                        )}
                                      </div>

                                      {/* Ações Rápidas por Tipo */}
                                      <div data-tour="deal.task-actions" className="flex items-center gap-1.5 shrink-0">
                                        {isNote && canEditDealNotes && editingNoteId !== act.id && (
                                          <>
                                            <SystemTooltip
                                              content={
                                                act.isPinned
                                                  ? act.pinnedByOperatorName
                                                    ? `Desafixar anotação (fixada por ${act.pinnedByOperatorName})`
                                                    : "Desafixar anotação"
                                                  : "Fixar anotação no topo"
                                              }
                                            >
                                              <button
                                                type="button"
                                                disabled={pinningNoteId === act.id}
                                                onClick={() => handleTogglePinNote(act.id, Boolean(act.isPinned))}
                                                className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
                                                  act.isPinned
                                                    ? "text-primary bg-primary/10 hover:bg-primary/20"
                                                    : "text-muted-foreground/60 hover:text-primary hover:bg-muted"
                                                }`}
                                                aria-label={act.isPinned ? "Desafixar anotação" : "Fixar anotação"}
                                                aria-pressed={Boolean(act.isPinned)}
                                              >
                                                {pinningNoteId === act.id ? (
                                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                ) : (
                                                  <Pin className={`h-3.5 w-3.5 ${act.isPinned ? "fill-current" : ""}`} />
                                                )}
                                              </button>
                                            </SystemTooltip>
                                            <SystemTooltip content="Editar anotação">
                                              <button
                                                type="button"
                                                onClick={() => handleStartEditNote(act.id, act.description || act.title || "")}
                                                className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground/70 hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                                                aria-label="Editar anotação"
                                              >
                                                <Pencil className="h-3.5 w-3.5" />
                                              </button>
                                            </SystemTooltip>
                                          </>
                                        )}
                                        {isPending && !isNote && (
                                          <>
                                            <SystemTooltip content="Finalizar tarefa (com anotação opcional)">
                                              <button
                                                type="button"
                                                onClick={() => handleToggleInlineCompleteActivity(act)}
                                                className={`flex h-7 items-center gap-1 rounded-lg bg-primary px-2 text-[11px] font-bold text-primary-foreground hover:opacity-90 transition-all cursor-pointer ${
                                                  completingInlineActivityId === act.id
                                                    ? "ring-2 ring-primary/40 ring-offset-1 ring-offset-background"
                                                    : ""
                                                }`}
                                              >
                                                <Check className="h-3 w-3" />
                                                <span>Concluir</span>
                                              </button>
                                            </SystemTooltip>

                                            <SystemTooltip content="Editar tarefa">
                                              <button
                                                type="button"
                                                onClick={() => handleOpenEditDealActivity(act)}
                                                className="flex h-7 items-center gap-1 rounded-lg border border-border bg-card px-2 text-[11px] font-semibold text-foreground hover:bg-muted transition-colors cursor-pointer"
                                              >
                                                <Pencil className="h-3 w-3 text-muted-foreground" />
                                                <span>Editar</span>
                                              </button>
                                            </SystemTooltip>

                                            <SystemTooltip content="Reagendar prazo">
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  if (reschedulingActivityId === act.id) {
                                                    setReschedulingActivityId(null);
                                                  } else {
                                                    setCompletingInlineActivityId(null);
                                                    setInlineCompletionNote("");
                                                    setReschedulingActivityId(act.id);
                                                    setRescheduleDueDate(act.dueDate ? act.dueDate.slice(0, 16) : "");
                                                  }
                                                }}
                                                className="flex h-7 items-center gap-1 rounded-lg border border-border bg-card px-2 text-[11px] font-semibold text-foreground hover:bg-muted transition-colors cursor-pointer"
                                              >
                                                <Calendar className="h-3 w-3 text-muted-foreground" />
                                                <span>Reagendar</span>
                                              </button>
                                            </SystemTooltip>

                                            <SystemTooltip content="Cancelar tarefa">
                                              <button
                                                type="button"
                                                onClick={() => handleCancelActivity(act.id)}
                                                className="flex h-7 items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/5 px-2 text-[11px] font-semibold text-red-600 hover:bg-red-500/10 transition-colors cursor-pointer"
                                              >
                                                <XCircle className="h-3 w-3" />
                                                <span>Cancelar</span>
                                              </button>
                                            </SystemTooltip>
                                          </>
                                        )}

                                        {isCancelled && (
                                          <SystemTooltip content="Reabrir tarefa cancelada como pendente">
                                            <button
                                              type="button"
                                              onClick={() => handleReopenActivity(act.id)}
                                              className="flex h-7 items-center gap-1 rounded-lg border border-border bg-card px-2 text-[11px] font-semibold text-foreground hover:bg-muted transition-colors cursor-pointer"
                                            >
                                              <RotateCcw className="h-3 w-3 text-primary" />
                                              <span>Reabrir</span>
                                            </button>
                                          </SystemTooltip>
                                        )}

                                        {!isNote && (
                                          <SystemTooltip content="Excluir tarefa">
                                            <button
                                              type="button"
                                              onClick={() => handleDeleteActivity(act.id)}
                                              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:text-rose-600 hover:bg-rose-500/10 transition-colors cursor-pointer"
                                            >
                                              <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                          </SystemTooltip>
                                        )}
                                      </div>
                                    </div>

                                    {/* Formulário Inline de Conclusão com Anotação / Observação Opcional */}
                                    {completingInlineActivityId === act.id && isPending && !isNote && (
                                      <div className="rounded-lg border border-primary/30 bg-card/95 p-3 space-y-2.5 shadow-2xs animate-in fade-in duration-150">
                                        <div className="flex items-center justify-between gap-2 flex-wrap">
                                          <div className="flex items-center gap-1.5">
                                            <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0" />
                                            <span className="text-[11px] font-bold text-foreground">
                                              Finalizar tarefa — Anotação / Observação
                                            </span>
                                            <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] font-semibold uppercase text-muted-foreground">
                                              Opcional
                                            </span>
                                          </div>
                                          <span className="text-[10px] text-muted-foreground">
                                            Escreva uma observação se desejar ou salve direto para concluir (Ctrl+Enter)
                                          </span>
                                        </div>

                                        <textarea
                                          rows={2}
                                          autoFocus
                                          disabled={isSavingInlineCompletion}
                                          value={inlineCompletionNote}
                                          onChange={(e) => setInlineCompletionNote(e.target.value)}
                                          onKeyDown={(e) => {
                                            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                                              e.preventDefault();
                                              void handleSaveInlineCompleteActivity(act.id);
                                            } else if (e.key === "Escape") {
                                              e.preventDefault();
                                              if (!isSavingInlineCompletion) {
                                                setCompletingInlineActivityId(null);
                                                setInlineCompletionNote("");
                                              }
                                            }
                                          }}
                                          placeholder="Adicione uma anotação ou observação sobre a conclusão desta tarefa (opcional)..."
                                          className="w-full rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/30 resize-y min-h-[60px]"
                                        />

                                        <div className="flex items-center justify-end gap-2">
                                          <button
                                            type="button"
                                            disabled={isSavingInlineCompletion}
                                            onClick={() => {
                                              setCompletingInlineActivityId(null);
                                              setInlineCompletionNote("");
                                            }}
                                            className="h-7 rounded-lg border border-border bg-card px-3 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer disabled:opacity-50"
                                          >
                                            Cancelar
                                          </button>
                                          <button
                                            type="button"
                                            disabled={isSavingInlineCompletion}
                                            onClick={() => void handleSaveInlineCompleteActivity(act.id)}
                                            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-primary px-3 text-[11px] font-bold text-primary-foreground hover:opacity-90 transition-opacity cursor-pointer shadow-2xs disabled:opacity-60"
                                          >
                                            {isSavingInlineCompletion ? (
                                              <Loader2 className="h-3 w-3 animate-spin" />
                                            ) : (
                                              <Check className="h-3 w-3" />
                                            )}
                                            <span>{isSavingInlineCompletion ? "Salvando..." : "Salvar e concluir"}</span>
                                          </button>
                                        </div>
                                      </div>
                                    )}

                                    {/* Formulário Inline de Reagendamento */}
                                    {reschedulingActivityId === act.id && (
                                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2 animate-in fade-in">
                                        <span className="text-[11px] font-bold text-foreground">Novo Prazo:</span>
                                        <SystemDateTimePicker
                                          mode="datetime"
                                          value={rescheduleDueDate}
                                          onChange={setRescheduleDueDate}
                                          tooltip="Selecione a nova data e horário da atividade"
                                        />
                                        <button
                                          type="button"
                                          disabled={reschedulingLoading || !rescheduleDueDate}
                                          onClick={() => handleRescheduleActivity(act.id, rescheduleDueDate)}
                                          className="h-7 rounded bg-primary px-3 text-[11px] font-bold text-primary-foreground hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50"
                                        >
                                          {reschedulingLoading ? "Salvando..." : "Salvar Prazo"}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setReschedulingActivityId(null)}
                                          className="h-7 rounded border border-border bg-card px-2.5 text-[11px] font-semibold text-muted-foreground hover:bg-muted cursor-pointer"
                                        >
                                          Cancelar
                                        </button>
                                      </div>
                                    )}

                                    {/* Metadados e Rodapé do Card */}
                                    <div className="flex items-center justify-between pt-1 border-t border-border/40 text-[10px] text-muted-foreground">
                                      <div className="flex items-center gap-3">
                                        {act.dueDate && (
                                          <span>
                                            Prazo: <span className="font-semibold text-foreground">{new Date(act.dueDate).toLocaleString("pt-BR")}</span>
                                          </span>
                                        )}
                                        {act.completedAt && (
                                          <span>
                                            Concluída em: {new Date(act.completedAt).toLocaleString("pt-BR")}
                                          </span>
                                        )}
                                        {act.assignedToOperatorName && (
                                          <span>
                                            Responsável: <span className="font-semibold text-foreground">{act.assignedToOperatorName}</span>
                                          </span>
                                        )}
                                      </div>
                                      <span>
                                        Criado em {new Date(act.createdAt).toLocaleDateString("pt-BR")}
                                        {(act.actorName || act.operatorName) ? ` por ${act.actorName || act.operatorName}` : ""}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })
                            ) : (
                              <p className="text-center py-8 text-xs text-muted-foreground/60 italic">
                                {tasksSubTab === "pending"
                                  ? "Nenhuma tarefa pendente nesta negociação."
                                  : tasksSubTab === "completed"
                                  ? "Nenhuma tarefa concluída nesta negociação."
                                  : tasksSubTab === "cancelled"
                                  ? "Nenhuma tarefa cancelada nesta negociação."
                                  : "Nenhuma nota comercial registrada."}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* ABA 2: CONVERSAS VINCULADAS */}
                {activeTab === "conversations" && (
                  <div className="space-y-4 animate-in fade-in-50 duration-200 slide-in-from-bottom-1">
                    {/* Topo da aba com ação de vincular */}
                    <div className="flex items-center justify-between border-b border-border/60 pb-3">
                      <div>
                        <h4 className="text-xs font-bold text-foreground">Atendimentos Vinculados</h4>
                        <p className="text-[11px] text-muted-foreground">
                          Conversas dos canais de mensagem vinculadas a este card
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          handleSearchConversations();
                          setShowLinkConvModal(true);
                        }}
                        className="flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground hover:bg-primary/90 transition-colors cursor-pointer shadow-xs"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Vincular Conversa</span>
                      </button>
                    </div>

                    {/* Modal para Vincular Conversa Existente */}
                    {showLinkConvModal && (
                      <div className="rounded-2xl border border-primary/30 bg-card p-4 shadow-lg space-y-3 animate-in fade-in">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-foreground">Vincular Atendimento Existente</span>
                          <button
                            type="button"
                            onClick={() => setShowLinkConvModal(false)}
                            className="p-1 text-muted-foreground hover:text-foreground"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>

                        <div className="flex gap-2">
                          <input
                            type="text"
                            placeholder="Buscar conversa por nome do cliente ou telefone..."
                            value={searchConvQuery}
                            onChange={(e) => setSearchConvQuery(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && handleSearchConversations()}
                            className="h-8 flex-1 rounded-xl border border-border bg-muted/20 px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                          />
                          <button
                            type="button"
                            onClick={handleSearchConversations}
                            className="h-8 px-3 rounded-xl bg-primary text-xs font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                          >
                            Buscar
                          </button>
                        </div>

                        <div className="max-h-56 overflow-y-auto space-y-1.5">
                          {searchingConvs ? (
                            <div className="py-6 text-center">
                              <Loader2 className="mx-auto h-5 w-5 animate-spin text-primary" />
                            </div>
                          ) : availableConvs.length === 0 ? (
                            <p className="py-6 text-center text-xs text-muted-foreground/60 italic">
                              Nenhuma conversa encontrada para vincular.
                            </p>
                          ) : (
                            availableConvs.map((cv: any) => {
                              const contactName = cv.customerName || cv.contact?.name || cv.name || "Cliente";
                              const contactPhone = cv.phone || cv.contact?.phone || "-";
                              return (
                                <div
                                  key={cv.id}
                                  className="flex items-center justify-between p-2.5 rounded-xl border border-border/60 hover:bg-muted/30 transition-colors"
                                >
                                  <div className="min-w-0 pr-2">
                                    <p className="text-xs font-bold text-foreground truncate">{contactName}</p>
                                    <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                                      <span>{contactPhone}</span>
                                      <span>•</span>
                                      <span className="uppercase">{cv.mainChannel || cv.channel || "WhatsApp"}</span>
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => handleLinkConversation(cv.id)}
                                    className="flex items-center gap-1 rounded-lg bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary hover:bg-primary hover:text-primary-foreground transition-colors cursor-pointer shrink-0"
                                  >
                                    <Link2 className="h-3 w-3" />
                                    <span>Vincular</span>
                                  </button>
                                </div>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}

                    {/* Lista de Conversas Vinculadas com DTO Rico */}
                    {deal?.conversations && deal.conversations.length > 0 ? (
                      deal.conversations.map((c: any) => {
                        const contactName = c.contactName || c.conversation?.customerName || "Cliente sem nome";
                        const contactPhone = c.contactPhone || c.conversation?.phone || "-";
                        const channel = (c.mainChannel || c.channel || c.conversation?.channel || "whatsapp").toLowerCase();
                        const queueState = c.queueState || c.conversation?.queueState || "meus";
                        const operatorName = c.operatorName || (c.conversation?.operatorId ? "Operador" : "Na Fila");

                        // Tradução amigável do queueState
                        const queueLabel =
                          queueState === "meus"
                            ? "Em atendimento"
                            : queueState === "fila"
                            ? "Na fila"
                            : queueState === "automacao"
                            ? "Automação / Bot"
                            : queueState === "finalizados"
                            ? "Finalizado"
                            : queueState;

                        return (
                          <div
                            key={c.id || c.linkId}
                            className="flex items-center justify-between rounded-xl border border-border bg-card p-3.5 shadow-xs hover:border-primary/40 transition-colors"
                          >
                            <div className="flex items-start gap-3 min-w-0">
                              {/* Avatar */}
                              {c.contactAvatar ? (
                                <img
                                  src={c.contactAvatar}
                                  alt={contactName}
                                  className="h-10 w-10 rounded-full object-cover shrink-0 border border-border"
                                />
                              ) : (
                                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 font-bold text-xs text-primary">
                                  {contactName.substring(0, 2).toUpperCase()}
                                </div>
                              )}

                              <div className="space-y-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-xs font-bold text-foreground">
                                    {contactName}
                                  </span>

                                  {/* Canal Real */}
                                  <span
                                    className="rounded bg-muted px-1.5 py-0.5 text-[9px] font-bold uppercase text-muted-foreground"
                                  >
                                    {channel}
                                  </span>

                                  {/* Estado / Fila */}
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                                      queueState === "finalizados"
                                        ? "bg-muted text-muted-foreground"
                                        : queueState === "fila"
                                        ? "bg-muted text-foreground"
                                        : "bg-primary/10 text-primary"
                                    }`}
                                  >
                                    {queueLabel}
                                  </span>

                                  {/* Responsável */}
                                  <span className="text-[10px] text-muted-foreground font-medium">
                                    • Resp: <span className="text-foreground">{operatorName}</span>
                                  </span>
                                </div>

                                <p className="text-[11px] text-muted-foreground truncate">
                                  Telefone: <span className="font-mono text-foreground">{contactPhone}</span>
                                  {c.linkedAt && (
                                    <span className="ml-2 opacity-75">
                                      (Vinculado em {new Date(c.linkedAt).toLocaleDateString("pt-BR")})
                                    </span>
                                  )}
                                </p>

                                {c.lastMessageText && (
                                  <div className="text-[11px] text-muted-foreground/90 max-w-md pt-0.5">
                                    {renderCrmMediaOrTextContent(c.lastMessageText)}
                                    {c.lastMessageTime && (
                                      <span className="ml-1 text-[10px] opacity-75 not-italic tabular-nums">
                                        • {formatBrtTimeAndDate(c.lastMessageTime) || new Date(c.lastMessageTime).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0 ml-3">
                              {/* Botão Abrir no Mini Chat */}
                              <SystemTooltip content="Abrir no Mini Chat">
                                <button
                                  type="button"
                                  onClick={() =>
                                    window.dispatchEvent(
                                      new CustomEvent("crm:open-mini-chat", {
                                        detail: {
                                          conversationId: c.conversationId || c.id,
                                          contactId: c.contactId,
                                          dealId: deal?.id,
                                          name: contactName,
                                          phone: contactPhone,
                                        },
                                      }),
                                    )
                                  }
                                  className="flex h-8 w-8 items-center justify-center rounded-xl border border-border/70 bg-muted/40 text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors cursor-pointer"
                                >
                                  <MessageCircle className="h-3.5 w-3.5" />
                                </button>
                              </SystemTooltip>

                              {/* Botão Abrir Chat */}
                              <SystemTooltip content="Abrir conversa no chat principal">
                                <AppNavLink
                                  href={buildChatRoutePath(c.conversationId || c.id)}
                                  onNavigate={() => handleOpenConversation(c.conversationId || c.id)}
                                  className="flex items-center gap-1.5 rounded-xl bg-primary/10 px-3 py-1.5 text-xs font-bold text-primary hover:bg-primary hover:text-primary-foreground transition-colors cursor-pointer"
                                >
                                  <span>Abrir Chat</span>
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </AppNavLink>
                              </SystemTooltip>

                              {/* Botão Desvincular */}
                              <SystemTooltip content="Desvincular atendimento deste negócio">
                                <button
                                  type="button"
                                  onClick={() => handleUnlinkConversation(c.conversationId || c.id)}
                                  className="flex h-8 w-8 items-center justify-center rounded-xl text-muted-foreground hover:bg-red-500/10 hover:text-red-500 transition-colors cursor-pointer"
                                >
                                  <Unlink className="h-3.5 w-3.5" />
                                </button>
                              </SystemTooltip>
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <div className="text-center py-10 space-y-2">
                        <MessageSquare className="mx-auto h-8 w-8 text-muted-foreground/40" />
                        <p className="text-xs text-muted-foreground/60 italic">
                          Nenhum atendimento vinculado a esta negociação ainda.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            handleSearchConversations();
                            setShowLinkConvModal(true);
                          }}
                          className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline cursor-pointer"
                        >
                          <Plus className="h-3 w-3" />
                          <span>Vincular primeira conversa</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* ABA DE EVIDÊNCIAS COMERCIAIS */}
                {activeTab === "evidence" && (
                  <div className="space-y-3 animate-in fade-in-50 duration-200 slide-in-from-bottom-1">
                    {deal?.evidences && deal.evidences.length > 0 ? (
                      deal.evidences.map((evi: any) => (
                        <div
                          key={evi.id}
                          className="rounded-xl border border-border bg-card p-4 shadow-xs space-y-3"
                        >
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <Bookmark className="h-4 w-4 text-primary fill-primary/20" />
                              <span className="text-xs font-bold text-foreground">
                                {evi.message?.author || "Mensagem de Chat"}
                              </span>
                              <span className="text-[10px] text-muted-foreground">
                                {evi.createdAt ? new Date(evi.createdAt).toLocaleString("pt-BR") : ""}
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              {evi.message?.conversationId && (
                                <SystemTooltip content="Abrir no Chat">
                                  <AppNavLink
                                    href={buildChatRoutePath(evi.message.conversationId)}
                                    onNavigate={() => handleOpenConversation(evi.message.conversationId)}
                                    className="flex items-center gap-1 rounded-lg bg-primary/10 px-2 py-1 text-[11px] font-bold text-primary hover:bg-primary hover:text-primary-foreground transition-colors cursor-pointer"
                                  >
                                    <MessageCircle className="h-3 w-3" />
                                    <span>Ver no Chat</span>
                                  </AppNavLink>
                                </SystemTooltip>
                              )}
                              <SystemTooltip content="Desmarcar evidência">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveEvidence(evi.id)}
                                  className="flex items-center gap-1 rounded-lg bg-red-500/10 px-2 py-1 text-[11px] font-bold text-red-600 hover:bg-red-500 hover:text-white transition-colors cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>Remover</span>
                                </button>
                              </SystemTooltip>
                            </div>
                          </div>

                          {/* Balão da Mensagem */}
                          <div className="rounded-lg bg-muted/50 p-3 text-xs text-foreground whitespace-pre-wrap border border-border/40">
                            {renderCrmMediaOrTextContent(evi.message?.content || evi.message?.text || "(Mensagem sem conteúdo textual)")}
                          </div>

                          {/* Nota Explicativa Comercial */}
                          {evi.note && (
                            <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 p-2.5 text-xs text-foreground">
                              <span className="font-bold shrink-0">Nota:</span>
                              <span className="italic">{evi.note}</span>
                            </div>
                          )}
                        </div>
                      ))
                    ) : (
                      <div className="text-center py-12 space-y-2">
                        <Bookmark className="h-8 w-8 text-muted-foreground/40 mx-auto" />
                        <p className="text-xs text-muted-foreground font-medium">
                          Nenhuma mensagem foi marcada como evidência comercial nesta negociação.
                        </p>
                        <p className="text-[11px] text-muted-foreground/60 max-w-sm mx-auto">
                          No painel de atendimento, passe o mouse sobre mensagens importantes (propostas, aprovações, dados de pagamento) e clique no ícone de evidência.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* ABA 4: PRODUTOS & PROPOSTA COMERCIAL */}
                {activeTab === "products" && (
                  <div className="space-y-6 animate-in fade-in-50 duration-200 slide-in-from-bottom-1">
                    {/* Cabeçalho da Seção de Produtos / Equipamentos */}
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
                      <div>
                        <span className="text-xs font-bold text-foreground block">
                          {isServiceMode
                            ? "Equipamentos & Peças do Chamado"
                            : "Composição Comercial & Itens da Negociação"}
                        </span>
                        <p className="text-[11px] text-muted-foreground">
                          {isServiceMode
                            ? "Vincule a máquina em atendimento, peças de reposição ou componentes de garantia."
                            : "Adicione itens do catálogo ou personalizados. O valor da negociação é recalculado automaticamente."}
                        </p>
                      </div>

                      {!isServiceMode && (
                        <div className="flex items-center gap-2">
                          <SystemTooltip content="Em desenvolvimento">
                            <button
                              type="button"
                              onClick={() => setDevFeatureModal("Emitir Proposta Comercial")}
                              className="flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-bold text-primary-foreground hover:opacity-90 transition-opacity cursor-pointer shadow-xs"
                            >
                              <FileText className="h-3.5 w-3.5" />
                              <span>Emitir Proposta Comercial</span>
                            </button>
                          </SystemTooltip>
                        </div>
                      )}
                    </div>

                    {/* Modal / Card Inline de Emissão de Proposta */}
                    {showProposalModal && (
                      <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 space-y-3 animate-in fade-in">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                            <FileText className="h-4 w-4 text-primary" />
                            Formalizar Proposta Comercial
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowProposalModal(false)}
                            className="text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                          <div>
                            <label className="text-[11px] font-semibold text-muted-foreground block mb-1">
                              Título da Proposta
                            </label>
                            <input
                              type="text"
                              value={proposalTitle}
                              onChange={(e) => setProposalTitle(e.target.value)}
                              placeholder={`Proposta Comercial - ${deal?.title || ""}`}
                              className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                          </div>

                          <div>
                            <label className="text-[11px] font-semibold text-muted-foreground block mb-1">
                              Validade (Dias)
                            </label>
                            <div className="relative flex items-center">
                              <input
                                type="text"
                                inputMode="numeric"
                                value={proposalValidityDays}
                                onChange={(e) => {
                                  const digits = e.target.value.replace(/\D/g, "");
                                  setProposalValidityDays(digits ? Math.max(1, parseInt(digits, 10)) : 15);
                                }}
                                className="h-8 w-full rounded-lg border border-border bg-card px-2.5 pr-14 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                              />
                              <div className="absolute right-1 flex items-center gap-0.5">
                                <SystemTooltip content="Diminuir validade (-1 dia)">
                                  <button
                                    type="button"
                                    onClick={() => setProposalValidityDays((prev) => Math.max(1, (Number(prev) || 15) - 1))}
                                    className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                                  >
                                    <ChevronDown className="h-3 w-3" />
                                  </button>
                                </SystemTooltip>
                                <SystemTooltip content="Aumentar validade (+1 dia)">
                                  <button
                                    type="button"
                                    onClick={() => setProposalValidityDays((prev) => (Number(prev) || 15) + 1)}
                                    className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                                  >
                                    <ChevronUp className="h-3 w-3" />
                                  </button>
                                </SystemTooltip>
                              </div>
                            </div>
                          </div>

                          <div>
                            <label className="text-[11px] font-semibold text-muted-foreground block mb-1">
                              Condições de Pagamento
                            </label>
                            <input
                              type="text"
                              value={proposalPaymentTerms}
                              onChange={(e) => setProposalPaymentTerms(e.target.value)}
                              className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                          </div>

                          <div>
                            <label className="text-[11px] font-semibold text-muted-foreground block mb-1">
                              Condições de Frete / Entrega
                            </label>
                            <input
                              type="text"
                              value={proposalDeliveryTerms}
                              onChange={(e) => setProposalDeliveryTerms(e.target.value)}
                              className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                          </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/40">
                          <button
                            type="button"
                            onClick={() => setShowProposalModal(false)}
                            className="h-7 px-3 rounded-lg border border-border text-xs text-muted-foreground hover:bg-muted cursor-pointer"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            onClick={handleGenerateProposal}
                            disabled={generatingProposal}
                            className="flex h-7 items-center gap-1.5 px-4 rounded-lg bg-primary text-xs font-bold text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
                          >
                            {generatingProposal ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Check className="h-3 w-3" />
                            )}
                            <span>Gerar Proposta Oficial</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Formulário: Adicionar Item ao Deal */}
                    <form onSubmit={handleAddProduct} className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                          <Plus className="h-3.5 w-3.5 text-primary" />
                          Adicionar Item à Negociação
                        </span>

                        {/* Atalho Catálogo */}
                        {catalogProducts.length > 0 && (() => {
                          const grouped = filterAndGroupCatalogProducts(
                            catalogProducts,
                            catalogSearch,
                            catalogGroupFilter,
                          );
                          return (
                            <div className="flex items-center gap-1.5">
                              <ShoppingBag className="h-3 w-3 text-muted-foreground" />
                              <Popover open={catalogPickerOpen} onOpenChange={setCatalogPickerOpen}>
                                <SystemTooltip content="Pesquisar e preencher dados a partir de um produto cadastrado no catálogo">
                                  <PopoverTrigger asChild>
                                    <button
                                      type="button"
                                      className="flex h-7 items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 text-[11px] text-foreground min-w-[210px] max-w-[320px] hover:bg-muted/40 cursor-pointer"
                                    >
                                      <span className="truncate">
                                        {selectedCatalogId
                                          ? catalogProducts.find((p) => p.id === selectedCatalogId)?.name || "-- Puxar do Catálogo --"
                                          : "-- Puxar do Catálogo --"}
                                      </span>
                                      <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
                                    </button>
                                  </PopoverTrigger>
                                </SystemTooltip>
                                <PopoverContent align="end" className="w-[400px] p-2.5">
                                  <div className="relative mb-2">
                                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                                    <input
                                      type="text"
                                      value={catalogSearch}
                                      onChange={(e) => setCatalogSearch(e.target.value)}
                                      placeholder={`Buscar máquina ou peça entre ${catalogProducts.length} itens...`}
                                      className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                                    />
                                  </div>

                                  {/* Abas de Agrupamento: Todos | Máquinas | Peças */}
                                  <div className="mb-2 flex items-center gap-1 rounded-lg bg-muted/60 p-1">
                                    {(
                                      [
                                        { id: "all" as const, label: "Todos", count: grouped.counts.all },
                                        { id: "maquinas" as const, label: "Máquinas", count: grouped.counts.maquinas },
                                        { id: "pecas" as const, label: "Peças", count: grouped.counts.pecas },
                                        ...(grouped.counts.servicos > 0
                                          ? [{ id: "servicos" as const, label: "Serviços", count: grouped.counts.servicos }]
                                          : []),
                                      ]
                                    ).map((tab) => {
                                      const active = catalogGroupFilter === tab.id;
                                      return (
                                        <button
                                          key={tab.id}
                                          type="button"
                                          onClick={() => setCatalogGroupFilter(tab.id)}
                                          className={`flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition cursor-pointer ${
                                            active
                                              ? "bg-card text-primary shadow-sm"
                                              : "text-muted-foreground hover:text-foreground"
                                          }`}
                                        >
                                          <span>{tab.label}</span>
                                          <span
                                            className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                                              active ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"
                                            }`}
                                          >
                                            {tab.count}
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>

                                  <div className="max-h-72 overflow-y-auto divide-y divide-border/40 rounded-md border border-border/60">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        handleSelectCatalogItem("");
                                        setCatalogPickerOpen(false);
                                      }}
                                      className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/50 cursor-pointer"
                                    >
                                      <span>-- Limpar seleção --</span>
                                    </button>

                                    {grouped.filtered.length === 0 && (
                                      <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                                        Nenhum item encontrado neste grupo para "{catalogSearch}".
                                      </div>
                                    )}

                                    {grouped.maquinas.length > 0 && (
                                      <div>
                                        <div className="sticky top-0 z-10 flex items-center justify-between bg-muted/90 backdrop-blur px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-primary">
                                          <span>Máquinas e Equipamentos</span>
                                          <span>{grouped.maquinas.length}</span>
                                        </div>
                                        <div className="divide-y divide-border/40">
                                          {grouped.maquinas.slice(0, 60).map((p) => (
                                            <button
                                              key={p.id}
                                              type="button"
                                              onClick={() => {
                                                handleSelectCatalogItem(p.id);
                                                setCatalogPickerOpen(false);
                                              }}
                                              className={`flex w-full items-start justify-between gap-2 px-2.5 py-2 text-left text-xs transition hover:bg-muted/60 cursor-pointer ${
                                                selectedCatalogId === p.id ? "bg-primary/10 font-semibold text-primary" : "text-foreground"
                                              }`}
                                            >
                                              <div className="min-w-0 flex-1">
                                                <div className="line-clamp-2 font-medium">{p.name}</div>
                                                <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                                                  {formatShortProductCategory(p.category)}
                                                </div>
                                              </div>
                                              <span className="shrink-0 font-semibold text-foreground">
                                                {(Number(p.unitPrice) || 0).toLocaleString("pt-BR", {
                                                  style: "currency",
                                                  currency: "BRL",
                                                })}
                                              </span>
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    )}

                                    {grouped.servicos.length > 0 && (
                                      <div>
                                        <div className="sticky top-0 z-10 flex items-center justify-between bg-muted/90 backdrop-blur px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-foreground">
                                          <span>Serviços</span>
                                          <span>{grouped.servicos.length}</span>
                                        </div>
                                        <div className="divide-y divide-border/40">
                                          {grouped.servicos.slice(0, 40).map((p) => (
                                            <button
                                              key={p.id}
                                              type="button"
                                              onClick={() => {
                                                handleSelectCatalogItem(p.id);
                                                setCatalogPickerOpen(false);
                                              }}
                                              className={`flex w-full items-start justify-between gap-2 px-2.5 py-2 text-left text-xs transition hover:bg-muted/60 cursor-pointer ${
                                                selectedCatalogId === p.id ? "bg-primary/10 font-semibold text-primary" : "text-foreground"
                                              }`}
                                            >
                                              <div className="min-w-0 flex-1">
                                                <div className="line-clamp-2 font-medium">{p.name}</div>
                                              </div>
                                              <span className="shrink-0 font-semibold text-muted-foreground">
                                                {(Number(p.unitPrice) || 0).toLocaleString("pt-BR", {
                                                  style: "currency",
                                                  currency: "BRL",
                                                })}
                                              </span>
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    )}

                                    {grouped.pecas.length > 0 && (
                                      <div>
                                        <div className="sticky top-0 z-10 flex items-center justify-between bg-muted/90 backdrop-blur px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                          <span>Peças e Insumos</span>
                                          <span>{grouped.pecas.length}</span>
                                        </div>
                                        <div className="divide-y divide-border/40">
                                          {grouped.pecas.slice(0, 60).map((p) => (
                                            <button
                                              key={p.id}
                                              type="button"
                                              onClick={() => {
                                                handleSelectCatalogItem(p.id);
                                                setCatalogPickerOpen(false);
                                              }}
                                              className={`flex w-full items-start justify-between gap-2 px-2.5 py-2 text-left text-xs transition hover:bg-muted/60 cursor-pointer ${
                                                selectedCatalogId === p.id ? "bg-primary/10 font-semibold text-primary" : "text-foreground"
                                              }`}
                                            >
                                              <div className="min-w-0 flex-1">
                                                <div className="line-clamp-2">{p.name}</div>
                                                <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                                                  Peças e Insumos{p.sku ? ` • ${p.sku}` : ""}
                                                </div>
                                              </div>
                                              <span className="shrink-0 font-semibold text-muted-foreground">
                                                {(Number(p.unitPrice) || 0).toLocaleString("pt-BR", {
                                                  style: "currency",
                                                  currency: "BRL",
                                                })}
                                              </span>
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </PopoverContent>
                              </Popover>
                            </div>
                          );
                        })()}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-12 gap-2 text-xs">
                        <div className="md:col-span-5">
                          <input
                            type="text"
                            required
                            placeholder="Nome / Descrição do produto ou serviço..."
                            value={newProductName}
                            onChange={(e) => setNewProductName(e.target.value)}
                            className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                          />
                        </div>

                        <div className="md:col-span-2">
                          <div className="relative flex items-center">
                            <input
                              type="text"
                              inputMode="decimal"
                              required
                              placeholder="Qtd"
                              value={newProductQty}
                              onChange={(e) => setNewProductQty(e.target.value.replace(/[^0-9.,]/g, ""))}
                              className="h-8 w-full rounded-lg border border-border bg-card px-2 pr-12 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                            <div className="absolute right-1 flex items-center gap-0.5">
                              <SystemTooltip content="Diminuir quantidade (-1)">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const cur = parseFloat(String(newProductQty || "1").replace(",", ".")) || 1;
                                    setNewProductQty(String(Math.max(1, cur - 1)));
                                  }}
                                  className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                                >
                                  <ChevronDown className="h-3 w-3" />
                                </button>
                              </SystemTooltip>
                              <SystemTooltip content="Aumentar quantidade (+1)">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const cur = parseFloat(String(newProductQty || "1").replace(",", ".")) || 1;
                                    setNewProductQty(String(cur + 1));
                                  }}
                                  className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                                >
                                  <ChevronUp className="h-3 w-3" />
                                </button>
                              </SystemTooltip>
                            </div>
                          </div>
                        </div>

                        <div className="md:col-span-2">
                          <div className="relative flex items-center">
                            <input
                              type="text"
                              inputMode="decimal"
                              required
                              placeholder="Preço R$"
                              value={newProductUnitPrice}
                              onChange={(e) => setNewProductUnitPrice(e.target.value.replace(/[^0-9.,]/g, ""))}
                              className="h-8 w-full rounded-lg border border-border bg-card px-2 pr-12 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                            <div className="absolute right-1 flex items-center gap-0.5">
                              <SystemTooltip content="Diminuir preço (-10)">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const cur = parseFloat(String(newProductUnitPrice || "0").replace(",", ".")) || 0;
                                    setNewProductUnitPrice(String(Math.max(0, cur - 10)));
                                  }}
                                  className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                                >
                                  <ChevronDown className="h-3 w-3" />
                                </button>
                              </SystemTooltip>
                              <SystemTooltip content="Aumentar preço (+10)">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const cur = parseFloat(String(newProductUnitPrice || "0").replace(",", ".")) || 0;
                                    setNewProductUnitPrice(String(cur + 10));
                                  }}
                                  className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                                >
                                  <ChevronUp className="h-3 w-3" />
                                </button>
                              </SystemTooltip>
                            </div>
                          </div>
                        </div>

                        <div className="md:col-span-2">
                          <div className="relative flex items-center">
                            <SystemTooltip
                              content={
                                newProductDiscountMode === "percent"
                                  ? "Alternar para desconto em Reais (R$)"
                                  : "Alternar para desconto em Porcentagem (%)"
                              }
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setNewProductDiscountMode((prev) =>
                                    prev === "percent" ? "amount" : "percent",
                                  )
                                }
                                className="absolute left-1.5 flex h-5 items-center justify-center rounded bg-primary/15 px-1.5 text-[10px] font-bold text-primary hover:bg-primary/25 cursor-pointer"
                              >
                                {newProductDiscountMode === "percent" ? "%" : "R$"}
                              </button>
                            </SystemTooltip>
                            <input
                              type="text"
                              inputMode="decimal"
                              placeholder={newProductDiscountMode === "percent" ? "Desconto %" : "Desconto R$"}
                              value={newProductDiscount}
                              onChange={(e) => setNewProductDiscount(e.target.value.replace(/[^0-9.,]/g, ""))}
                              className="h-8 w-full rounded-lg border border-border bg-card pl-8 pr-11 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                            <div className="absolute right-1 flex items-center gap-0.5">
                              <SystemTooltip
                                content={
                                  newProductDiscountMode === "percent"
                                    ? "Diminuir desconto (-1%)"
                                    : "Diminuir desconto (-R$ 10)"
                                }
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    const cur = parseFloat(String(newProductDiscount || "0").replace(",", ".")) || 0;
                                    const step = newProductDiscountMode === "percent" ? 1 : 10;
                                    const next = Math.max(0, cur - step);
                                    setNewProductDiscount(next > 0 ? String(next) : "");
                                  }}
                                  className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                                >
                                  <ChevronDown className="h-3 w-3" />
                                </button>
                              </SystemTooltip>
                              <SystemTooltip
                                content={
                                  newProductDiscountMode === "percent"
                                    ? "Aumentar desconto (+1%)"
                                    : "Aumentar desconto (+R$ 10)"
                                }
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    const cur = parseFloat(String(newProductDiscount || "0").replace(",", ".")) || 0;
                                    const step = newProductDiscountMode === "percent" ? 1 : 10;
                                    const next =
                                      newProductDiscountMode === "percent"
                                        ? Math.min(100, cur + step)
                                        : cur + step;
                                    setNewProductDiscount(String(next));
                                  }}
                                  className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                                >
                                  <ChevronUp className="h-3 w-3" />
                                </button>
                              </SystemTooltip>
                            </div>
                          </div>
                        </div>

                        <div className="md:col-span-1 flex items-center">
                          <SystemTooltip content="Adicionar produto">
                            <button
                              type="submit"
                              disabled={addingProduct || !newProductName.trim() || !newProductUnitPrice}
                              className="flex h-8 w-full items-center justify-center rounded-lg bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                            >
                              {addingProduct ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-4 w-4" />}
                            </button>
                          </SystemTooltip>
                        </div>
                      </div>
                    </form>

                    {/* Tabela de Produtos Vinculados */}
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-foreground block">
                          Itens Cadastrados ({deal?.products?.length || 0})
                        </span>

                        {deal?.products && deal.products.length > 0 && (
                          <Popover open={globalDiscountOpen} onOpenChange={setGlobalDiscountOpen}>
                            <SystemTooltip content="Aplicar um desconto percentual ou em Reais sobre todos os itens da negociação">
                              <PopoverTrigger asChild>
                                <button
                                  type="button"
                                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-[11px] font-bold text-primary hover:bg-muted/50 transition-colors cursor-pointer"
                                >
                                  <Percent className="h-3 w-3" />
                                  <span>Aplicar Desconto Geral</span>
                                </button>
                              </PopoverTrigger>
                            </SystemTooltip>
                            <PopoverContent align="end" className="w-80 p-3 space-y-3">
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                                  <Percent className="h-3.5 w-3.5 text-primary" />
                                  Desconto Geral na Negociação
                                </span>
                              </div>

                              <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1">
                                <button
                                  type="button"
                                  onClick={() => setGlobalDiscountMode("percent")}
                                  className={`rounded-md py-1 text-[11px] font-semibold transition cursor-pointer ${
                                    globalDiscountMode === "percent"
                                      ? "bg-card text-primary shadow-sm"
                                      : "text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  Porcentagem (%)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setGlobalDiscountMode("amount")}
                                  className={`rounded-md py-1 text-[11px] font-semibold transition cursor-pointer ${
                                    globalDiscountMode === "amount"
                                      ? "bg-card text-primary shadow-sm"
                                      : "text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  Valor (R$)
                                </button>
                              </div>

                              <div className="flex flex-wrap items-center gap-1">
                                {[3, 5, 7, 10, 15].map((pct) => (
                                  <button
                                    key={pct}
                                    type="button"
                                    disabled={savingGlobalDiscount}
                                    onClick={() => void handleApplyGlobalDiscount(pct)}
                                    className="rounded-md border border-border bg-muted/40 px-2 py-1 text-[11px] font-semibold text-foreground hover:border-primary hover:text-primary transition cursor-pointer"
                                  >
                                    -{pct}%
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  disabled={savingGlobalDiscount}
                                  onClick={() => void handleApplyGlobalDiscount(0)}
                                  className="rounded-md border border-border bg-muted/40 px-2 py-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground transition cursor-pointer"
                                >
                                  Zerar
                                </button>
                              </div>

                              <div className="relative flex items-center">
                                <span className="absolute left-2.5 text-xs font-bold text-muted-foreground">
                                  {globalDiscountMode === "percent" ? "%" : "R$"}
                                </span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={globalDiscountInput}
                                  onChange={(e) =>
                                    setGlobalDiscountInput(e.target.value.replace(/[^0-9.,]/g, ""))
                                  }
                                  placeholder={
                                    globalDiscountMode === "percent"
                                      ? "Ex: 10"
                                      : "Ex: 73,40"
                                  }
                                  className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                                />
                              </div>

                              <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                  type="button"
                                  onClick={() => setGlobalDiscountOpen(false)}
                                  className="rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted cursor-pointer"
                                >
                                  Cancelar
                                </button>
                                <button
                                  type="button"
                                  disabled={savingGlobalDiscount || !globalDiscountInput.trim()}
                                  onClick={() => void handleApplyGlobalDiscount()}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
                                >
                                  {savingGlobalDiscount && <Loader2 className="h-3 w-3 animate-spin" />}
                                  Aplicar
                                </button>
                              </div>
                            </PopoverContent>
                          </Popover>
                        )}
                      </div>

                      {deal?.products && deal.products.length > 0 ? (() => {
                        const grossTotalCents = deal.products.reduce((acc: number, item: any) => {
                          const q = parseFloat(String(item.quantity || "1")) || 1;
                          const pCents = Math.round((parseFloat(String(item.unitPrice || "0")) || 0) * 100);
                          return acc + Math.round(q * pCents);
                        }, 0);
                        const netTotalCents = Math.round((parseFloat(String(deal.value || "0")) || 0) * 100);
                        const totalDiscountCents = Math.max(0, grossTotalCents - netTotalCents);
                        const totalDiscountPct =
                          grossTotalCents > 0 ? (totalDiscountCents / grossTotalCents) * 100 : 0;

                        return (
                          <div className="rounded-xl border border-border overflow-hidden bg-card">
                            <table className="w-full text-left text-xs border-collapse">
                              <thead>
                                <tr className="border-b border-border bg-muted/40 text-[11px] font-bold text-muted-foreground">
                                  <th className="p-3">Produto / Serviço</th>
                                  <th className="p-3 text-right">Qtd</th>
                                  <th className="p-3 text-right">Unitário</th>
                                  <th className="p-3 text-right">Desconto</th>
                                  <th className="p-3 text-right">Subtotal</th>
                                  <th className="p-3 text-center w-12">Ação</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-border/60">
                                {deal.products.map((item: any) => {
                                  const qtyNum = parseFloat(String(item.quantity || "1")) || 1;
                                  const unitNum = parseFloat(String(item.unitPrice || "0")) || 0;
                                  const grossNum = qtyNum * unitNum;
                                  const netNum = parseFloat(String(item.totalPrice || "0")) || 0;
                                  const discPct = parseFloat(String(item.discountPercent || "0")) || 0;
                                  const discAmount = Math.max(0, grossNum - netNum);
                                  const isPopoverOpen = editingDiscountItemId === item.id;

                                  // Cálculo de prévia ao vivo dentro do Popover de Desconto do Item
                                  const previewInputNum =
                                    parseFloat(String(itemDiscountInput || "0").replace(",", ".")) || 0;
                                  let previewDiscountAmount = 0;
                                  let previewDiscountPct = 0;
                                  let previewFinalSubtotal = grossNum;

                                  if (itemDiscountMode === "percent") {
                                    previewDiscountPct = Math.min(100, Math.max(0, previewInputNum));
                                    previewDiscountAmount = grossNum * (previewDiscountPct / 100);
                                    previewFinalSubtotal = Math.max(0, grossNum - previewDiscountAmount);
                                  } else if (itemDiscountMode === "amount") {
                                    previewDiscountAmount = Math.min(grossNum, Math.max(0, previewInputNum));
                                    previewFinalSubtotal = Math.max(0, grossNum - previewDiscountAmount);
                                    previewDiscountPct =
                                      grossNum > 0 ? (previewDiscountAmount / grossNum) * 100 : 0;
                                  } else {
                                    previewFinalSubtotal = Math.min(
                                      grossNum,
                                      Math.max(0, previewInputNum > 0 ? previewInputNum : grossNum),
                                    );
                                    previewDiscountAmount = Math.max(0, grossNum - previewFinalSubtotal);
                                    previewDiscountPct =
                                      grossNum > 0 ? (previewDiscountAmount / grossNum) * 100 : 0;
                                  }

                                  return (
                                    <tr key={item.id} className="hover:bg-muted/10 transition-colors">
                                      <td className="p-3 font-semibold text-foreground">
                                        {item.name}
                                        {item.notes && (
                                          <span className="block text-[10px] text-muted-foreground font-normal">
                                            {item.notes}
                                          </span>
                                        )}
                                      </td>
                                      <td className="p-3 text-right text-muted-foreground">
                                        {qtyNum.toLocaleString("pt-BR", { maximumFractionDigits: 3 })}
                                      </td>
                                      <td className="p-3 text-right text-muted-foreground whitespace-nowrap">
                                        {unitNum.toLocaleString("pt-BR", {
                                          style: "currency",
                                          currency: "BRL",
                                        })}
                                      </td>
                                      <td className="p-3 text-right">
                                        <Popover
                                          open={isPopoverOpen}
                                          onOpenChange={(open) => {
                                            if (open) handleOpenItemDiscount(item);
                                            else setEditingDiscountItemId(null);
                                          }}
                                        >
                                          <SystemTooltip content="Clique para aplicar ou editar o desconto deste item (% ou R$)">
                                            <PopoverTrigger asChild>
                                              {discPct > 0 || discAmount >= 0.01 ? (
                                                <button
                                                  type="button"
                                                  className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-bold text-primary hover:bg-primary/20 transition cursor-pointer whitespace-nowrap"
                                                >
                                                  <span>
                                                    -{discPct.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%
                                                  </span>
                                                  <span className="text-[10px] font-normal opacity-85">
                                                    (-
                                                    {discAmount.toLocaleString("pt-BR", {
                                                      style: "currency",
                                                      currency: "BRL",
                                                    })}
                                                    )
                                                  </span>
                                                  <Pencil className="h-2.5 w-2.5 ml-0.5 opacity-75" />
                                                </button>
                                              ) : (
                                                <button
                                                  type="button"
                                                  className="inline-flex items-center gap-1 rounded-md border border-dashed border-border bg-muted/30 px-2 py-1 text-[11px] font-semibold text-muted-foreground hover:border-primary hover:text-primary transition cursor-pointer whitespace-nowrap"
                                                >
                                                  <Percent className="h-3 w-3" />
                                                  <span>Desconto</span>
                                                </button>
                                              )}
                                            </PopoverTrigger>
                                          </SystemTooltip>

                                          <PopoverContent align="end" className="w-80 p-3 space-y-3 text-left">
                                            <div className="space-y-0.5">
                                              <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
                                                <Percent className="h-3.5 w-3.5 text-primary" />
                                                <span>Desconto no Item</span>
                                              </div>
                                              <p className="text-[11px] text-muted-foreground line-clamp-1">
                                                {item.name}
                                              </p>
                                            </div>

                                            {/* Modo de Desconto: % | R$ | Preço Final */}
                                            <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1">
                                              {(
                                                [
                                                  { id: "percent" as const, label: "Porcentagem (%)" },
                                                  { id: "amount" as const, label: "Desconto (R$)" },
                                                  { id: "final" as const, label: "Preço Final" },
                                                ]
                                              ).map((m) => {
                                                const active = itemDiscountMode === m.id;
                                                return (
                                                  <button
                                                    key={m.id}
                                                    type="button"
                                                    onClick={() => {
                                                      setItemDiscountMode(m.id);
                                                      if (m.id === "percent") {
                                                        setItemDiscountInput(discPct > 0 ? String(discPct) : "");
                                                      } else if (m.id === "amount") {
                                                        setItemDiscountInput(
                                                          discAmount > 0 ? discAmount.toFixed(2).replace(".", ",") : "",
                                                        );
                                                      } else {
                                                        setItemDiscountInput(netNum.toFixed(2).replace(".", ","));
                                                      }
                                                    }}
                                                    className={`rounded-md px-1.5 py-1 text-[10px] font-semibold transition cursor-pointer ${
                                                      active
                                                        ? "bg-card text-primary shadow-sm"
                                                        : "text-muted-foreground hover:text-foreground"
                                                    }`}
                                                  >
                                                    {m.label}
                                                  </button>
                                                );
                                              })}
                                            </div>

                                            {/* Atalhos rápidos de porcentagem */}
                                            <div className="flex flex-wrap items-center gap-1">
                                              {[3, 5, 7, 10, 15, 20].map((pct) => (
                                                <button
                                                  key={pct}
                                                  type="button"
                                                  disabled={savingItemDiscount}
                                                  onClick={() => void handleSaveItemDiscount(item, pct)}
                                                  className="rounded-md border border-border bg-muted/40 px-2 py-1 text-[11px] font-semibold text-foreground hover:border-primary hover:text-primary transition cursor-pointer"
                                                >
                                                  -{pct}%
                                                </button>
                                              ))}
                                              {discPct > 0 && (
                                                <button
                                                  type="button"
                                                  disabled={savingItemDiscount}
                                                  onClick={() => void handleSaveItemDiscount(item, 0)}
                                                  className="rounded-md border border-border bg-muted/40 px-2 py-1 text-[11px] font-semibold text-destructive hover:bg-destructive/10 transition cursor-pointer"
                                                >
                                                  Zerar
                                                </button>
                                              )}
                                            </div>

                                            {/* Campo de Valor do Desconto */}
                                            <div className="relative flex items-center">
                                              <span className="absolute left-2.5 text-xs font-bold text-muted-foreground">
                                                {itemDiscountMode === "percent" ? "%" : "R$"}
                                              </span>
                                              <input
                                                type="text"
                                                inputMode="decimal"
                                                value={itemDiscountInput}
                                                onChange={(e) =>
                                                  setItemDiscountInput(e.target.value.replace(/[^0-9.,]/g, ""))
                                                }
                                                placeholder={
                                                  itemDiscountMode === "percent"
                                                    ? "Informe o % de desconto..."
                                                    : itemDiscountMode === "amount"
                                                      ? "Valor do desconto em R$..."
                                                      : "Novo preço final em R$..."
                                                }
                                                className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                                              />
                                            </div>

                                            {/* Resumo ao vivo do cálculo */}
                                            <div className="rounded-lg border border-border/70 bg-muted/30 p-2.5 space-y-1 text-[11px]">
                                              <div className="flex items-center justify-between text-muted-foreground">
                                                <span>Valor Bruto:</span>
                                                <span>
                                                  {grossNum.toLocaleString("pt-BR", {
                                                    style: "currency",
                                                    currency: "BRL",
                                                  })}
                                                </span>
                                              </div>
                                              <div className="flex items-center justify-between text-primary font-semibold">
                                                <span>Desconto:</span>
                                                <span>
                                                  -
                                                  {previewDiscountAmount.toLocaleString("pt-BR", {
                                                    style: "currency",
                                                    currency: "BRL",
                                                  })}{" "}
                                                  ({previewDiscountPct.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%)
                                                </span>
                                              </div>
                                              <div className="flex items-center justify-between border-t border-border/60 pt-1 font-bold text-foreground">
                                                <span>Subtotal Final:</span>
                                                <span>
                                                  {previewFinalSubtotal.toLocaleString("pt-BR", {
                                                    style: "currency",
                                                    currency: "BRL",
                                                  })}
                                                </span>
                                              </div>
                                            </div>

                                            <div className="flex items-center justify-end gap-2 pt-1">
                                              <button
                                                type="button"
                                                onClick={() => setEditingDiscountItemId(null)}
                                                className="rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted cursor-pointer"
                                              >
                                                Cancelar
                                              </button>
                                              <button
                                                type="button"
                                                disabled={savingItemDiscount}
                                                onClick={() => void handleSaveItemDiscount(item)}
                                                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
                                              >
                                                {savingItemDiscount && (
                                                  <Loader2 className="h-3 w-3 animate-spin" />
                                                )}
                                                Aplicar Desconto
                                              </button>
                                            </div>
                                          </PopoverContent>
                                        </Popover>
                                      </td>
                                      <td className="p-3 text-right font-bold text-foreground whitespace-nowrap">
                                        {discAmount >= 0.01 && (
                                          <span className="block text-[10px] font-normal text-muted-foreground line-through">
                                            {grossNum.toLocaleString("pt-BR", {
                                              style: "currency",
                                              currency: "BRL",
                                            })}
                                          </span>
                                        )}
                                        {netNum.toLocaleString("pt-BR", {
                                          style: "currency",
                                          currency: "BRL",
                                        })}
                                      </td>
                                      <td className="p-3 text-center">
                                        <SystemTooltip content="Remover item">
                                          <button
                                            type="button"
                                            onClick={() => handleRemoveProduct(item.id)}
                                            className="p-1 rounded text-destructive hover:bg-destructive/10 transition-colors cursor-pointer"
                                          >
                                            <Trash2 className="h-3.5 w-3.5" />
                                          </button>
                                        </SystemTooltip>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                              <tfoot>
                                {totalDiscountCents > 0 && (
                                  <>
                                    <tr className="border-t border-border/60 bg-muted/15 text-[11px] text-muted-foreground">
                                      <td colSpan={4} className="px-3 py-1.5 text-right">
                                        Subtotal Bruto:
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-semibold">
                                        {(grossTotalCents / 100).toLocaleString("pt-BR", {
                                          style: "currency",
                                          currency: "BRL",
                                        })}
                                      </td>
                                      <td></td>
                                    </tr>
                                    <tr className="bg-muted/15 text-[11px] font-semibold text-primary">
                                      <td colSpan={4} className="px-3 py-1.5 text-right">
                                        Desconto Total Concedido ({totalDiscountPct.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%):
                                      </td>
                                      <td className="px-3 py-1.5 text-right">
                                        -
                                        {(totalDiscountCents / 100).toLocaleString("pt-BR", {
                                          style: "currency",
                                          currency: "BRL",
                                        })}
                                      </td>
                                      <td></td>
                                    </tr>
                                  </>
                                )}
                                <tr className="border-t border-border bg-muted/30 font-bold text-xs">
                                  <td colSpan={4} className="p-3 text-right text-muted-foreground">
                                    Valor Total Recalculado:
                                  </td>
                                  <td className="p-3 text-right text-primary font-extrabold text-sm whitespace-nowrap">
                                    {(parseFloat(deal.value || "0") || 0).toLocaleString("pt-BR", {
                                      style: "currency",
                                      currency: "BRL",
                                    })}
                                  </td>
                                  <td></td>
                                </tr>
                              </tfoot>
                            </table>
                          </div>
                        );
                      })() : (
                        <div className="rounded-xl border border-dashed border-border p-6 text-center space-y-1 bg-muted/5">
                          <Package className="h-6 w-6 text-muted-foreground/40 mx-auto" />
                          <p className="text-xs text-muted-foreground font-medium">
                            Nenhum item específico adicionado a esta negociação.
                          </p>
                          <p className="text-[11px] text-muted-foreground/60">
                            Adicione os produtos para que o orçamento seja gerado com precisão e transparência.
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Propostas Comerciais Emitidas (oculto em funis Pós-Venda / Suporte) */}
                    {!isServiceMode && (
                    <div
                      onClick={() => setDevFeatureModal("Propostas Comerciais Emitidas")}
                      className="space-y-3 pt-2 rounded-xl border border-dashed border-border/80 bg-muted/10 p-4 hover:border-primary/40 hover:bg-primary/[0.02] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-foreground block">
                          Propostas Comerciais Emitidas ({deal?.proposals?.length || 0})
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                          Em desenvolvimento
                        </span>
                      </div>

                      {deal?.proposals && deal.proposals.length > 0 ? (
                        <div className="space-y-3">
                          {deal.proposals.map((prop: any) => {
                            const statusColor =
                              prop.status === "rejected"
                                ? "bg-primary/10 text-primary border-primary/20"
                                : "bg-muted text-foreground border-border";

                            const statusLabel =
                              prop.status === "accepted"
                                ? "Aceita"
                                : prop.status === "sent"
                                ? "Enviada"
                                : prop.status === "copied"
                                ? "Texto Copiado"
                                : prop.status === "rejected"
                                ? "Recusada"
                                : prop.status === "expired"
                                ? "Expirada"
                                : "Rascunho";

                            return (
                              <div
                                key={prop.id}
                                className="rounded-xl border border-border bg-card p-4 space-y-3 shadow-xs"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <FileText className="h-4 w-4 text-primary" />
                                    <span className="text-xs font-bold text-foreground">
                                      {prop.proposalNumber}
                                    </span>
                                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusColor}`}>
                                      {statusLabel}
                                    </span>
                                    <span className="text-[11px] text-muted-foreground">
                                      • {new Date(prop.createdAt).toLocaleDateString("pt-BR")}
                                    </span>
                                  </div>

                                  <div className="flex items-center gap-2">
                                    <SystemTooltip content="Copiar texto formatado para o WhatsApp (marca como 'Texto Copiado')">
                                      <button
                                        type="button"
                                        onClick={() => handleCopyProposalText(prop)}
                                        className="flex h-7 items-center gap-1 rounded-lg border border-border bg-muted/30 px-2.5 text-xs font-semibold text-foreground hover:bg-muted transition-colors cursor-pointer"
                                      >
                                        <Copy className="h-3 w-3" />
                                        <span>Copiar p/ WhatsApp</span>
                                      </button>
                                    </SystemTooltip>

                                    {/* Ações de Status */}
                                    {(prop.status === "draft" || prop.status === "copied") && (
                                      <SystemTooltip content="Confirmar que a proposta foi efetivamente enviada ao cliente">
                                        <button
                                          type="button"
                                          onClick={() => handleUpdateProposalStatus(prop.id, "sent")}
                                          className="h-7 px-2.5 rounded-lg bg-primary text-xs font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                                        >
                                          Confirmar Envio
                                        </button>
                                      </SystemTooltip>
                                    )}

                                    {prop.status === "sent" && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => handleUpdateProposalStatus(prop.id, "accepted")}
                                          className="h-7 px-2.5 rounded-lg bg-primary text-xs font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                                        >
                                          Aceita
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleUpdateProposalStatus(prop.id, "rejected")}
                                          className="h-7 px-2.5 rounded-lg border border-red-500/30 text-xs font-bold text-red-600 hover:bg-red-500/10 cursor-pointer"
                                        >
                                          Recusada
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </div>

                                <div className="text-xs text-muted-foreground space-y-1">
                                  <div className="flex justify-between font-semibold text-foreground">
                                    <span>{prop.title}</span>
                                    <span className="text-primary font-bold text-sm">
                                      R$ {parseFloat(prop.total).toFixed(2)}
                                    </span>
                                  </div>
                                  <div className="text-[11px]">
                                    Pagamento: <span className="text-foreground">{prop.paymentTerms}</span> | Frete:{" "}
                                    <span className="text-foreground">{prop.deliveryTerms}</span> | Validade:{" "}
                                    <span className="text-foreground">{prop.validityDays} dias</span>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-[11px] text-muted-foreground/60 italic">
                          Nenhuma proposta formal emitida para este negócio ainda.
                        </p>
                      )}
                    </div>
                    )}
                  </div>
                )}

                {/* ABA 6: ARQUIVOS & DOCUMENTOS */}
                {activeTab === "files" && (
                  <div className="space-y-6 animate-in fade-in-50 duration-200 slide-in-from-bottom-1">
                    {/* Área de Upload Direto da Máquina / Drag & Drop */}
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsDraggingOver(true);
                      }}
                      onDragLeave={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsDraggingOver(false);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsDraggingOver(false);
                        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                          handleFilesUpload(e.dataTransfer.files);
                        }
                      }}
                      onClick={() => fileInputRef.current?.click()}
                      className={`relative flex flex-col items-center justify-center p-6 rounded-2xl border-2 border-dashed transition-all cursor-pointer ${
                        isDraggingOver
                          ? "border-primary bg-primary/10 scale-[1.01]"
                          : "border-border hover:border-primary/50 bg-card hover:bg-muted/30"
                      }`}
                    >
                      <input
                        type="file"
                        multiple
                        ref={fileInputRef}
                        onChange={(e) => {
                          if (e.target.files && e.target.files.length > 0) {
                            handleFilesUpload(e.target.files);
                          }
                        }}
                        className="hidden"
                      />

                      {uploadingFile ? (
                        <div className="flex flex-col items-center gap-2.5 py-3">
                          <Loader2 className="h-8 w-8 text-primary animate-spin" />
                          <div className="text-center">
                            <p className="text-xs font-bold text-foreground">
                              Enviando {uploadingFilesCount > 1 ? `${uploadingFilesCount} arquivos` : "arquivo"}...
                            </p>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              Gravando com segurança na negociação. Aguarde...
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center text-center gap-2">
                          <div className="h-12 w-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center shadow-sm">
                            <UploadCloud className="h-6 w-6" />
                          </div>
                          <div>
                            <p className="text-xs font-bold text-foreground">
                              Arraste e solte arquivos aqui, ou{" "}
                              <span className="text-primary underline">clique para procurar</span> no seu computador
                            </p>
                            <p className="text-[11px] text-muted-foreground mt-1 max-w-md">
                              Suporta <strong>todos os tipos de arquivos</strong> (vídeos, fotos, planilhas, PDFs, documentos Word, arquivos ZIP, etc.) • Limite de até <strong>100MB</strong> por arquivo
                            </p>
                          </div>

                          <div className="mt-2 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-muted text-xs font-semibold text-foreground hover:bg-muted/80 transition-colors">
                            <FileUp className="h-3.5 w-3.5 text-primary" />
                            <span>Selecionar Arquivo(s) da Máquina</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Lista de Arquivos com Filtro por Categoria */}
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-foreground block">
                          Documentos e Anexos ({deal?.files?.length || 0})
                        </span>
                        {deal?.files && deal.files.length > 0 && (
                          <span className="text-[10px] text-muted-foreground">
                            Clique em qualquer arquivo para abrir o visualizador completo
                          </span>
                        )}
                      </div>

                      {deal?.files && deal.files.length > 0 && (() => {
                        const allFiles: any[] = deal.files || [];
                        const normalizeGroup = (f: any) => {
                          const cat = getFileCategory(f.fileName || "", f.mimeType || "");
                          if (cat === "image") return "image";
                          if (cat === "video" || cat === "audio") return "video";
                          if (cat === "spreadsheet") return "spreadsheet";
                          if (cat === "pdf") return "pdf";
                          if (cat === "document" || cat === "text") return "document";
                          if (cat === "archive") return "archive";
                          return "other";
                        };
                        const counts: Record<string, number> = {
                          all: allFiles.length,
                          image: 0,
                          video: 0,
                          spreadsheet: 0,
                          pdf: 0,
                          document: 0,
                          archive: 0,
                          other: 0,
                        };
                        allFiles.forEach((f) => {
                          const g = normalizeGroup(f);
                          counts[g] = (counts[g] || 0) + 1;
                        });

                        const filterTabs = [
                          { key: "all", label: "Todos" },
                          { key: "image", label: "Fotos & Imagens" },
                          { key: "video", label: "Vídeos & Áudios" },
                          { key: "spreadsheet", label: "Planilhas" },
                          { key: "pdf", label: "PDFs" },
                          { key: "document", label: "Word & Docs" },
                          { key: "archive", label: "RAR & Compactados" },
                          { key: "other", label: "Outros" },
                        ];

                        const filteredFiles =
                          filesCategoryFilter === "all"
                            ? allFiles
                            : allFiles.filter((f) => normalizeGroup(f) === filesCategoryFilter);

                        return (
                          <>
                            <div className="flex items-center gap-1.5 flex-wrap border-b border-border/60 pb-2">
                              {filterTabs.map((tab) => {
                                const count = counts[tab.key] || 0;
                                if (tab.key !== "all" && count === 0 && filesCategoryFilter !== tab.key) {
                                  return null;
                                }
                                const active = filesCategoryFilter === tab.key;
                                return (
                                  <button
                                    key={tab.key}
                                    type="button"
                                    onClick={() => setFilesCategoryFilter(tab.key as typeof filesCategoryFilter)}
                                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                                      active
                                        ? "bg-primary text-primary-foreground shadow-2xs"
                                        : "bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground"
                                    }`}
                                  >
                                    <span>{tab.label}</span>
                                    <span
                                      className={`rounded-full px-1.5 py-0.2 text-[9px] ${
                                        active ? "bg-primary-foreground/20 text-primary-foreground" : "bg-card text-foreground"
                                      }`}
                                    >
                                      {count}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>

                            {filteredFiles.length > 0 ? (
                              <div className="space-y-2">
                                {filteredFiles.map((file: any) => {
                                  const cat = getFileCategory(file.fileName, file.mimeType);
                                  const badge = getCategoryBadge(cat, file.fileName);
                                  const BadgeIcon = badge.icon;
                                  const downloadUrl =
                                    file.downloadUrl || `/api/crm/deals/${deal.id}/files/${file.id}?download=1`;

                                  return (
                                    <div
                                      key={file.id}
                                      onClick={() => {
                                        setPreviewFile(file);
                                        setIsPreviewOpen(true);
                                      }}
                                      className="flex items-center justify-between rounded-xl border border-border bg-card p-3 hover:border-primary/50 hover:shadow-sm transition-all cursor-pointer group"
                                    >
                                      <div className="flex items-center gap-3 min-w-0">
                                        <div
                                          className={`h-10 w-10 rounded-xl border flex items-center justify-center shrink-0 ${badge.color}`}
                                        >
                                          <BadgeIcon className="h-5 w-5" />
                                        </div>
                                        <div className="min-w-0">
                                          <div className="flex items-center gap-2">
                                            <p className="text-xs font-bold text-foreground truncate max-w-sm sm:max-w-md group-hover:text-primary transition-colors">
                                              {file.fileName}
                                            </p>
                                            <span
                                              className={`px-1.5 py-0.2 rounded text-[9px] font-bold uppercase tracking-wider border ${badge.color}`}
                                            >
                                              {badge.label}
                                            </span>
                                          </div>
                                          <div className="flex items-center gap-2 text-[10px] text-muted-foreground mt-0.5">
                                            <span className="font-semibold text-foreground/80">
                                              {formatBytes(file.fileSize)}
                                            </span>
                                            <span>•</span>
                                            <span>
                                              {new Date(file.createdAt).toLocaleString("pt-BR", {
                                                dateStyle: "short",
                                                timeStyle: "short",
                                              })}
                                            </span>
                                            {(file.uploaderName || file.uploadedByName) && (
                                              <>
                                                <span>•</span>
                                                <span>Por: {file.uploaderName || file.uploadedByName}</span>
                                              </>
                                            )}
                                            {file.conversationId && (
                                              <span className="text-primary font-semibold">(Vindo do Chat)</span>
                                            )}
                                          </div>
                                        </div>
                                      </div>

                                      <div
                                        className="flex items-center gap-1 shrink-0"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <SystemTooltip content="Visualizar arquivo em tamanho grande">
                                          <button
                                            type="button"
                                            data-tour="deal.file-preview"
                                            onClick={() => {
                                              setPreviewFile(file);
                                              setIsPreviewOpen(true);
                                            }}
                                            className="h-8 px-2.5 rounded-lg border border-border bg-muted/30 text-xs font-semibold text-foreground hover:bg-muted hover:border-primary/40 transition-colors flex items-center gap-1.5 cursor-pointer"
                                          >
                                            <Eye className="h-3.5 w-3.5 text-primary" />
                                            <span>Visualizar</span>
                                          </button>
                                        </SystemTooltip>

                                        <SystemTooltip content="Baixar para seu computador">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              void downloadDealFileSafely(downloadUrl, file.fileName);
                                            }}
                                            className="h-8 px-2.5 rounded-lg border border-border bg-muted/30 text-xs font-semibold text-foreground hover:bg-muted transition-colors flex items-center gap-1.5 cursor-pointer"
                                          >
                                            <Download className="h-3.5 w-3.5" />
                                            <span className="hidden sm:inline">Baixar</span>
                                          </button>
                                        </SystemTooltip>

                                        <SystemTooltip content="Excluir arquivo permanentemente">
                                          <button
                                            type="button"
                                            disabled={deletingFileIds.includes(file.id)}
                                            onClick={() => handleDeleteFile(file.id)}
                                            className="h-8 w-8 rounded-lg border border-border hover:bg-rose-500/10 disabled:opacity-50 disabled:cursor-not-allowed text-muted-foreground hover:text-rose-600 flex items-center justify-center transition-colors cursor-pointer"
                                          >
                                            {deletingFileIds.includes(file.id) ? (
                                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                            ) : (
                                              <Trash2 className="h-3.5 w-3.5" />
                                            )}
                                          </button>
                                        </SystemTooltip>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <p className="text-center py-6 text-xs text-muted-foreground/60 italic">
                                Nenhum arquivo nesta categoria.
                              </p>
                            )}
                          </>
                        );
                      })()}

                      {(!deal?.files || deal.files.length === 0) && (
                        <div className="flex flex-col items-center justify-center p-8 rounded-xl border border-border/60 bg-muted/10 text-center">
                          <Paperclip className="h-8 w-8 text-muted-foreground/40 mb-2" />
                          <p className="text-xs font-semibold text-muted-foreground">
                            Nenhum arquivo ou documento anexado a este negócio ainda.
                          </p>
                          <p className="text-[11px] text-muted-foreground/60 mt-0.5">
                            Arraste arquivos para o quadro acima ou clique para selecionar.
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* ABA 7: QUESTIONÁRIOS E BRIEFINGS */}
                {activeTab === "questionnaires" && (
                  <div className="space-y-6 animate-in fade-in-50 duration-200 slide-in-from-bottom-1">
                    {/* Formulário de Qualificação Técnica */}
                    <form onSubmit={handleSaveQuestionnaire} className="rounded-xl border border-border bg-card p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                          <ClipboardCheck className="h-4 w-4 text-primary" />
                          Preencher Questionário de Qualificação & Briefing
                        </span>
                        <span className="text-[10px] text-primary font-bold">
                          Versão {(deal?.questionnaires?.length || 0) + 1}.0
                        </span>
                      </div>

                      <div className="space-y-3 text-xs">
                        <div>
                          <label className="text-[11px] font-semibold text-muted-foreground block mb-1">
                            Título do Formulário
                          </label>
                          <input
                            type="text"
                            value={questTitle}
                            onChange={(e) => setQuestTitle(e.target.value)}
                            className="h-8 w-full rounded-lg border border-border bg-muted/20 px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="text-[11px] font-semibold text-muted-foreground block mb-1">
                              Volume mensal estimado de demanda
                            </label>
                            <input
                              type="text"
                              placeholder="Ex: 50.000 unidades / mês..."
                              value={questVolume}
                              onChange={(e) => setQuestVolume(e.target.value)}
                              className="h-8 w-full rounded-lg border border-border bg-muted/20 px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                          </div>

                          <div>
                            <label className="text-[11px] font-semibold text-muted-foreground block mb-1">
                              Aplicação técnica do produto
                            </label>
                            <input
                              type="text"
                              placeholder="Ex: Perfumaria / Cosméticos / Linha Farmacêutica..."
                              value={questApplication}
                              onChange={(e) => setQuestApplication(e.target.value)}
                              className="h-8 w-full rounded-lg border border-border bg-muted/20 px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                          </div>

                          <div>
                            <label className="text-[11px] font-semibold text-muted-foreground block mb-1">
                              Cliente já testou amostras físicas?
                            </label>
                            <Select value={questHasSample} onValueChange={setQuestHasSample}>
                              <SelectTrigger className="h-8 w-full rounded-lg border border-border bg-muted/20 px-2.5 text-xs text-foreground focus:ring-1 focus:ring-primary">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="Sim - Aprovado" className="text-xs">Sim - Amostra aprovada tecnicamente</SelectItem>
                                <SelectItem value="Sim - Em teste" className="text-xs">Sim - Em teste de compatibilidade</SelectItem>
                                <SelectItem value="Não - Requer envio" className="text-xs">Não - Precisa enviar amostras</SelectItem>
                                <SelectItem value="Não se aplica" className="text-xs">Não se aplica</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>

                          <div>
                            <label className="text-[11px] font-semibold text-muted-foreground block mb-1">
                              Previsão de Fechamento Comercial
                            </label>
                            <input
                              type="text"
                              placeholder="Ex: Esta semana / Próximo mês..."
                              value={questForecast}
                              onChange={(e) => setQuestForecast(e.target.value)}
                              className="h-8 w-full rounded-lg border border-border bg-muted/20 px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                          </div>
                        </div>

                        <div className="flex justify-end pt-1">
                          <button
                            type="submit"
                            disabled={savingQuest}
                            className="h-8 px-4 rounded-lg bg-primary text-xs font-bold text-primary-foreground hover:bg-primary/90 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {savingQuest ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                            <span>Salvar Respostas do Questionário</span>
                          </button>
                        </div>
                      </div>
                    </form>

                    {/* Histórico de Questionários */}
                    <div className="space-y-3">
                      <span className="text-xs font-bold text-foreground block">
                        Questionários Preenchidos ({deal?.questionnaires?.length || 0})
                      </span>

                      {deal?.questionnaires && deal.questionnaires.length > 0 ? (
                        <div className="space-y-3">
                          {deal.questionnaires.map((q: any) => (
                            <div
                              key={q.id}
                              className="rounded-xl border border-border bg-card p-4 space-y-2 hover:border-primary/40 transition-colors"
                            >
                              <div className="flex items-center justify-between text-xs font-bold text-foreground border-b border-border/60 pb-2">
                                <span className="flex items-center gap-2">
                                  <ClipboardCheck className="h-4 w-4 text-primary" />
                                  {q.formTitle} (v{q.version})
                                </span>
                                <span className="text-[10px] text-muted-foreground font-normal">
                                  {new Date(q.createdAt).toLocaleDateString("pt-BR")} às{" "}
                                  {new Date(q.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                                  {q.filledByName && ` • Por: ${q.filledByName}`}
                                </span>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1">
                                {Array.isArray(q.answers) &&
                                  q.answers.map((ans: any, idx: number) => (
                                    <div key={idx} className="rounded-lg bg-muted/20 p-2 space-y-0.5">
                                      <span className="text-[10px] font-bold text-muted-foreground block">
                                        {ans.question}
                                      </span>
                                      <span className="text-foreground font-semibold">{String(ans.answer)}</span>
                                    </div>
                                  ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-muted-foreground/60 italic">
                          Nenhum questionário respondido para este negócio ainda.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {/* ABA 8: E-MAILS COMERCIAIS */}
                {activeTab === "emails" && deal && (
                  <DealEmailTab dealId={deal.id} onSent={loadDealDetail} />
                )}

                {/* ABA 5: HISTÓRICO UNIFICADO */}
                {activeTab === "history" && (
                  <div className="space-y-4 animate-in fade-in-50 duration-200 slide-in-from-bottom-1">
                    {/* Barra de Filtros e Ação Criar Anotação (Alinhada como nas Fotos 3 e 4) */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3">
                      <div className="flex items-center gap-4 flex-wrap">
                        {/* Filtro "Do" */}
                        <div className="flex items-center gap-1.5">
                          <label htmlFor="crm-history-source-filter" className="text-xs font-bold text-foreground">
                            Do
                          </label>
                          <Select
                            value={historySourceFilter}
                            onValueChange={(val) => setHistorySourceFilter(val as typeof historySourceFilter)}
                          >
                            <SelectTrigger data-tour="deal.marketing-history" id="crm-history-source-filter" className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-semibold text-foreground min-w-[130px]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="all" className="text-xs font-medium">Todos</SelectItem>
                              <SelectItem value="conversas" className="text-xs font-medium">Conversas</SelectItem>
                              <SelectItem value="crm" className="text-xs font-medium">CRM</SelectItem>
                              <SelectItem value="marketing" className="text-xs font-medium">RD Marketing</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {/* Filtro "Exibir" */}
                        <div className="flex items-center gap-1.5">
                          <label htmlFor="crm-history-filter" className="text-xs font-bold text-foreground">
                            Exibir
                          </label>
                          <Select
                            value={historyFilter}
                            onValueChange={(val) => setHistoryFilter(val as typeof historyFilter)}
                          >
                            <SelectTrigger id="crm-history-filter" className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-semibold text-foreground min-w-[160px]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="all" className="text-xs font-medium">Todos os eventos</SelectItem>
                              <SelectItem value="activity" className="text-xs font-medium">Atividades & Notas</SelectItem>
                              <SelectItem value="event" className="text-xs font-medium">Alterações</SelectItem>
                              <SelectItem value="proposal" className="text-xs font-medium">Propostas</SelectItem>
                              <SelectItem value="evidence" className="text-xs font-medium">Evidências</SelectItem>
                              <SelectItem value="file" className="text-xs font-medium">Arquivos</SelectItem>
                              <SelectItem value="email" className="text-xs font-medium">E-mails</SelectItem>
                              <SelectItem value="questionnaire" className="text-xs font-medium">Questionários</SelectItem>
                              <SelectItem value="conversion" className="text-xs font-medium">Conversões RD Marketing</SelectItem>
                              <SelectItem value="opportunity" className="text-xs font-medium">Oportunidades RD Marketing</SelectItem>
                              <SelectItem value="automation" className="text-xs font-medium">Pontos de automação</SelectItem>
                              <SelectItem value="commercial" className="text-xs font-medium">Vendas e perdas informadas ao RD</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      {/* Botão "+ Criar anotação" */}
                      <button
                        type="button"
                        onClick={() => setIsCreatingNote(!isCreatingNote)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary/10 px-3.5 text-xs font-bold text-primary hover:bg-primary hover:text-primary-foreground transition-colors cursor-pointer whitespace-nowrap shadow-2xs"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Criar anotação</span>
                      </button>
                    </div>

                    {/* Jornada RD Marketing (Negociações vinculadas agora têm aba própria após Evidências) */}
                    {(historySourceFilter === "all" || historySourceFilter === "marketing") && <RdMarketingJourneyControls
                      currentDealId={dealId || ""}
                      contacts={journeyContacts} contactId={journeyContactId}
                      onContact={contactId=>setJourneySelection({ dealId: dealId || "", contactId })}
                      onLoad={()=>{ setJourneyEnabledFor(journeyContext); if (rdJourney.error) void rdJourney.refresh(); }} journey={rdJourney}
                      hideRelatedDeals={true}
                    />}
                    <AnimatePresence>
                      {isCreatingNote && (
                        <motion.div
                          initial={{ opacity: 0, height: 0, y: -8 }}
                          animate={{ opacity: 1, height: "auto", y: 0 }}
                          exit={{ opacity: 0, height: 0, y: -8 }}
                          transition={{ duration: 0.22, ease: "easeInOut" }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!isDraggingNoteEditor) setIsDraggingNoteEditor(true);
                          }}
                          onDragLeave={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (e.currentTarget === e.target) setIsDraggingNoteEditor(false);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setIsDraggingNoteEditor(false);
                            if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
                              void handleInsertFilesIntoNoteEditor(e.dataTransfer.files, {
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }
                          }}
                          className={`overflow-hidden rounded-sm border p-4 space-y-3 shadow-xs transition-colors ${
                            isDraggingNoteEditor
                              ? "border-primary bg-primary/[0.04] ring-1 ring-primary/30"
                              : "border-border bg-card"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-xs font-bold text-foreground">Anotação</span>
                            <span className="text-[10px] text-muted-foreground">
                              {isUploadingNoteInlineFile
                                ? "Enviando arquivo e inserindo no texto..."
                                : "Cole (Ctrl+V), arraste e solte ou clique em Anexar para inserir fotos e arquivos direto no texto"}
                            </span>
                          </div>

                          <input
                            type="file"
                            multiple
                            ref={noteFileInputRef}
                            onChange={(e) => {
                              if (e.target.files && e.target.files.length > 0) {
                                handleAddNoteFiles(e.target.files);
                                e.target.value = "";
                              }
                            }}
                            className="hidden"
                          />

                          {/* Toolbar de Formatação Visual (WYSIWYG) + Anexo de Arquivos */}
                          <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2 flex-wrap">
                            <div className="flex items-center gap-1">
                              <SystemTooltip content="Negrito (Ctrl+B)">
                                <button
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => handleFormatNote("bold")}
                                  className={`p-1.5 rounded transition-colors cursor-pointer ${
                                    noteActiveFormats.bold
                                      ? "bg-primary/15 text-primary border border-primary/30"
                                      : "hover:bg-muted text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  <Bold className="h-3.5 w-3.5" />
                                </button>
                              </SystemTooltip>
                              <SystemTooltip content="Itálico (Ctrl+I)">
                                <button
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => handleFormatNote("italic")}
                                  className={`p-1.5 rounded transition-colors cursor-pointer ${
                                    noteActiveFormats.italic
                                      ? "bg-primary/15 text-primary border border-primary/30"
                                      : "hover:bg-muted text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  <Italic className="h-3.5 w-3.5" />
                                </button>
                              </SystemTooltip>
                              <SystemTooltip content="Lista com marcadores">
                                <button
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => handleFormatNote("bullet")}
                                  className={`p-1.5 rounded transition-colors cursor-pointer ${
                                    noteActiveFormats.bullet
                                      ? "bg-primary/15 text-primary border border-primary/30"
                                      : "hover:bg-muted text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  <List className="h-3.5 w-3.5" />
                                </button>
                              </SystemTooltip>
                              <SystemTooltip content="Lista numerada">
                                <button
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => handleFormatNote("numbered")}
                                  className={`p-1.5 rounded transition-colors cursor-pointer ${
                                    noteActiveFormats.numbered
                                      ? "bg-primary/15 text-primary border border-primary/30"
                                      : "hover:bg-muted text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  <ListOrdered className="h-3.5 w-3.5" />
                                </button>
                              </SystemTooltip>
                              <SystemTooltip content="Inserir link">
                                <button
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => handleFormatNote("link")}
                                  className={`p-1.5 rounded transition-colors cursor-pointer ${
                                    isNoteLinkPromptOpen
                                      ? "bg-primary/15 text-primary border border-primary/30"
                                      : "hover:bg-muted text-muted-foreground hover:text-foreground"
                                  }`}
                                >
                                  <Link2 className="h-3.5 w-3.5" />
                                </button>
                              </SystemTooltip>
                            </div>

                            <SystemTooltip content="Anexar foto, planilha, PDF, Word, RAR ou qualquer arquivo">
                              <button
                                type="button"
                                onClick={() => noteFileInputRef.current?.click()}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/30 px-2.5 py-1 text-[11px] font-semibold text-foreground hover:bg-muted hover:border-primary/40 transition-colors cursor-pointer"
                              >
                                <Paperclip className="h-3.5 w-3.5 text-primary" />
                                <span>Anexar arquivo</span>
                              </button>
                            </SystemTooltip>
                          </div>

                          {/* Barra inline para inserir link real */}
                          {isNoteLinkPromptOpen && (
                            <div className="flex flex-wrap items-center gap-2 rounded-sm border border-border bg-muted/30 p-2">
                              <input
                                type="text"
                                placeholder="Texto do link (opcional)"
                                value={noteLinkLabel}
                                onChange={(e) => setNoteLinkLabel(e.target.value)}
                                className="flex-1 min-w-[130px] h-7 rounded-sm border border-border bg-card px-2 text-xs text-foreground outline-none focus:border-primary"
                              />
                              <input
                                type="url"
                                placeholder="https://..."
                                value={noteLinkUrl}
                                onChange={(e) => setNoteLinkUrl(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    handleInsertNoteLink();
                                  }
                                }}
                                className="flex-1 min-w-[160px] h-7 rounded-sm border border-border bg-card px-2 text-xs text-foreground outline-none focus:border-primary"
                                autoFocus
                              />
                              <button
                                type="button"
                                onClick={handleInsertNoteLink}
                                className="h-7 rounded-sm bg-primary px-2.5 text-[11px] font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                              >
                                Inserir
                              </button>
                              <button
                                type="button"
                                onClick={() => setIsNoteLinkPromptOpen(false)}
                                className="h-7 rounded-sm border border-border bg-card px-2 text-[11px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                              >
                                Fechar
                              </button>
                            </div>
                          )}

                          {/* Editor Rich-Text Visual (WYSIWYG) */}
                          <div className="relative">
                            {!inlineNoteText.trim() && (
                              <div className="pointer-events-none absolute top-0 left-0 text-xs text-muted-foreground/60 select-none">
                                Digite aqui os detalhes da anotação ou pressione Ctrl+V para colar imagens/arquivos...
                              </div>
                            )}
                            <div
                              data-tour="deal.note-editor" ref={noteEditorRef}
                              contentEditable
                              suppressContentEditableWarning
                              onInput={syncNoteEditorState}
                              onPaste={handleNotePaste}
                              onDragOver={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                if (!isDraggingNoteEditor) setIsDraggingNoteEditor(true);
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setIsDraggingNoteEditor(false);
                                if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
                                  void handleInsertFilesIntoNoteEditor(e.dataTransfer.files, {
                                    x: e.clientX,
                                    y: e.clientY,
                                  });
                                }
                              }}
                              onKeyUp={updateNoteToolbarState}
                              onMouseUp={updateNoteToolbarState}
                              className="w-full bg-transparent text-xs text-foreground outline-none min-h-[90px] leading-relaxed break-words [&_b]:font-extrabold [&_strong]:font-extrabold [&_i]:italic [&_em]:italic [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-1 [&_a]:text-primary [&_a]:font-semibold [&_a]:underline"
                            />
                            {isUploadingNoteInlineFile && (
                              <div className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-primary/25 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold text-primary">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                <span>Inserindo arquivo na anotação...</span>
                              </div>
                            )}
                          </div>

                          {/* Pré-visualização de fotos e arquivos anexados na anotação */}
                          {notePendingFiles.length > 0 && (
                            <div className="rounded-lg border border-border/80 bg-muted/20 p-2.5 space-y-2">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                                Anexos da Anotação ({notePendingFiles.length}) — serão salvos também na aba Arquivos
                              </span>
                              <div className="flex flex-wrap gap-2">
                                {notePendingFiles.map((file, idx) => {
                                  const cat = getFileCategory(file.name, file.type);
                                  const badge = getCategoryBadge(cat, file.name);
                                  const BadgeIcon = badge.icon;
                                  const isImage = cat === "image";
                                  return (
                                    <div
                                      key={`${file.name}-${idx}`}
                                      className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs shadow-2xs max-w-xs"
                                    >
                                      {isImage ? (
                                        <img
                                          src={URL.createObjectURL(file)}
                                          alt={file.name}
                                          className="h-8 w-8 rounded object-cover border border-border shrink-0"
                                          onLoad={(e) => URL.revokeObjectURL((e.target as HTMLImageElement).src)}
                                        />
                                      ) : (
                                        <div className={`flex h-7 w-7 items-center justify-center rounded border shrink-0 ${badge.color}`}>
                                          <BadgeIcon className="h-3.5 w-3.5" />
                                        </div>
                                      )}
                                      <div className="min-w-0 flex-1">
                                        <p className="text-[11px] font-semibold text-foreground truncate">{file.name}</p>
                                        <p className="text-[9px] text-muted-foreground">
                                          {badge.label} • {formatBytes(file.size)}
                                        </p>
                                      </div>
                                      <SystemTooltip content="Remover anexo">
                                        <button
                                          type="button"
                                          onClick={() => handleRemoveNotePendingFile(idx)}
                                          className="p-0.5 text-muted-foreground hover:text-destructive cursor-pointer shrink-0"
                                        >
                                          <X className="h-3.5 w-3.5" />
                                        </button>
                                      </SystemTooltip>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Rodapé: Cancelar e Salvar no histórico */}
                          <div className="flex items-center justify-between pt-2 border-t border-border/40">
                            <button
                              type="button"
                              onClick={() => {
                                if (noteEditorRef.current) {
                                  noteEditorRef.current.innerHTML = "";
                                }
                                setIsCreatingNote(false);
                                setIsNoteLinkPromptOpen(false);
                                setNotePendingFiles([]);
                                setInlineNoteText("");
                              }}
                              className="text-xs font-semibold text-muted-foreground hover:text-foreground hover:underline cursor-pointer"
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              disabled={isSavingNote || (!inlineNoteText.trim() && notePendingFiles.length === 0)}
                              onClick={handleSaveInlineNote}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-primary-foreground shadow-xs hover:opacity-90 transition-opacity disabled:opacity-50 cursor-pointer"
                            >
                              {isSavingNote && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              <span>Salvar no histórico</span>
                            </button>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {filteredTimeline.length > 0 ? (
                      <div className="crm-deal-timeline relative pl-7 border-l-2 border-border/70 space-y-3.5 pt-2 pb-6 w-full pr-4">
                        {filteredTimeline.map((item: any) => {
                          const isLeadOrImportant = item.category === "event" && item.title.includes("criou");
                          const bulletColor = item.isNote
                            ? "border-primary bg-primary"
                            : item.category === "evidence"
                            ? "border-purple-500 bg-purple-500"
                            : item.category === "proposal"
                            ? "border-emerald-500 bg-emerald-500"
                            : isLeadOrImportant
                            ? "border-purple-600 bg-purple-600"
                            : "border-muted-foreground/40 bg-muted-foreground/40";

                          const authorInitials = (() => {
                            if (!item.author) return "CRM";
                            const parts = item.author.trim().split(/\s+/);
                            if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
                            return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
                          })();

                          return (
                            <div key={item.id} className="relative group">
                              {/* Marcador na linha do tempo com bullet colorido e anel elegante */}
                              <div className={`absolute -left-[37px] top-3.5 flex h-4.5 w-4.5 items-center justify-center rounded-full shadow-xs z-10 ${
                                item.isNote && item.isPinned
                                  ? "bg-primary border-2 border-primary text-primary-foreground"
                                  : "bg-card border-2 border-border"
                              }`}>
                                {item.isNote && item.isPinned ? (
                                  <Pin className="h-2.5 w-2.5 fill-current" />
                                ) : (
                                  <div className={`h-2 w-2 rounded-full ${bulletColor}`} />
                                )}
                              </div>

                              <div className={`crm-timeline-item rounded-sm border backdrop-blur-xs p-4 shadow-xs transition-all ${
                                item.isNote && item.isPinned
                                  ? "border-primary/40 bg-primary/[0.03] hover:border-primary/60"
                                  : "border-border/80 bg-card/85 hover:border-primary/40 hover:bg-card"
                              }`}>
                                {/* Cabeçalho do Card */}
                                <div className="flex items-center justify-between gap-3 text-xs">
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    {/* Foto do operador ou iniciais */}
                                    {item.authorAvatar ? (
                                      <img
                                        src={item.authorAvatar}
                                        alt={item.author}
                                        className="h-7 w-7 shrink-0 rounded-full object-cover border border-border"
                                      />
                                    ) : (
                                      <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-bold text-[10px] ${
                                        item.isNote
                                          ? "bg-primary/10 text-primary border border-primary/20"
                                          : "bg-muted text-muted-foreground border border-border"
                                      }`}>
                                        {authorInitials}
                                      </div>
                                    )}

                                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                                      <span className="font-bold text-foreground text-xs">
                                        {item.author}
                                      </span>
                                      <span className="text-muted-foreground text-xs">
                                        {item.isNote
                                          ? item.noteTaskCompletionTitle
                                            ? `adicionou uma anotação ao concluir "${item.noteTaskCompletionTitle}":`
                                            : item.isRdImport
                                            ? "importou histórico do RD Station:"
                                            : item.noteDisplayTitle
                                            ? `registrou "${item.noteDisplayTitle}":`
                                            : "adicionou uma anotação:"
                                          : item.category === "activity"
                                          ? "criou a tarefa:"
                                          : item.title}
                                      </span>
                                      <span className={`rounded-full px-2 py-0.5 text-[9px] font-bold tracking-wide uppercase ${item.badgeColor}`}>
                                        {item.source === "marketing"
                                          ? "RD Marketing"
                                          : item.isRdImport
                                          ? "RD Station"
                                          : item.isNote && item.isAiAuthor
                                          ? "Triagem IA"
                                          : item.source === "conversas"
                                          ? "Conversas"
                                          : item.category === "event"
                                          ? "Auditoria"
                                          : item.category === "activity"
                                          ? item.isNote
                                            ? "Anotação"
                                            : "Tarefa"
                                          : item.category === "proposal"
                                          ? "Proposta"
                                          : item.category === "evidence"
                                          ? "Evidência"
                                          : item.category === "file"
                                          ? "Arquivo"
                                          : item.category === "email"
                                          ? "E-mail"
                                          : item.category === "questionnaire"
                                          ? "Questionário"
                                          : "Atividade"}
                                      </span>
                                      {item.isNote && item.isPinned && (
                                        <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 border border-primary/25 px-2 py-0.5 text-[9px] font-bold tracking-wide uppercase text-primary">
                                          <Pin className="h-2.5 w-2.5 fill-current" />
                                          <span>Fixada</span>
                                        </span>
                                      )}
                                      {item.category === "event" && (item.sourceChannel || item.actorType || item.clientIp) && (
                                        <SystemTooltip
                                          content={[
                                            item.actorTypeLabel ? `Quem agiu: ${item.actorTypeLabel}` : null,
                                            item.sourceChannelLabel
                                              ? `Canal: ${item.sourceChannelLabel}${item.mcpKeyLabel ? ` (${item.mcpKeyLabel})` : ""}`
                                              : null,
                                            item.clientIp ? `IP: ${item.clientIp}` : null,
                                            item.createdAtBrt ? `Horário: ${item.createdAtBrt}` : null,
                                          ]
                                            .filter(Boolean)
                                            .join(" · ")}
                                        >
                                          <span className="inline-flex items-center gap-1.5 flex-wrap">
                                            {item.actorTypeLabel && (
                                              <span
                                                className={`rounded-full px-2 py-0.5 text-[9px] font-bold tracking-wide border ${
                                                  item.actorType === "ai"
                                                    ? "bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/25"
                                                    : item.actorType === "system"
                                                    ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/25"
                                                    : "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/25"
                                                }`}
                                              >
                                                {item.actorTypeLabel}
                                              </span>
                                            )}
                                            {item.sourceChannelLabel && (
                                              <span
                                                className={`rounded-full px-2 py-0.5 text-[9px] font-bold tracking-wide border ${
                                                  item.sourceChannel === "mcp"
                                                    ? "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/25"
                                                    : item.sourceChannel === "webhook"
                                                    ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/25"
                                                    : "bg-muted text-muted-foreground border-border"
                                                }`}
                                              >
                                                {item.sourceChannelLabel}
                                                {item.mcpKeyLabel ? ` · ${item.mcpKeyLabel}` : ""}
                                              </span>
                                            )}
                                            {item.clientIp && (
                                              <span className="rounded-md bg-muted/70 border border-border px-1.5 py-0.5 text-[9px] font-mono text-muted-foreground">
                                                IP {item.clientIp}
                                              </span>
                                            )}
                                          </span>
                                        </SystemTooltip>
                                      )}
                                    </div>
                                  </div>

                                  {/* Ícones discretos de fixar e editar anotação + Data / Hora alinhada */}
                                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground/80 font-medium shrink-0">
                                    {item.isNote && item.activityId && canEditDealNotes && editingNoteId !== item.activityId && (
                                      <div className="flex items-center gap-0.5">
                                        <SystemTooltip
                                          content={
                                            item.isPinned
                                              ? item.pinnedByOperatorName
                                                ? `Desafixar anotação (fixada por ${item.pinnedByOperatorName})`
                                                : "Desafixar anotação"
                                              : "Fixar anotação no topo"
                                          }
                                        >
                                          <button
                                            type="button"
                                            disabled={pinningNoteId === item.activityId}
                                            onClick={() => handleTogglePinNote(item.activityId!, Boolean(item.isPinned))}
                                            className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer disabled:opacity-50 ${
                                              item.isPinned
                                                ? "text-primary bg-primary/10 hover:bg-primary/20"
                                                : "text-muted-foreground/55 hover:text-primary hover:bg-muted/70"
                                            }`}
                                            aria-label={item.isPinned ? "Desafixar anotação" : "Fixar anotação"}
                                            aria-pressed={Boolean(item.isPinned)}
                                          >
                                            {pinningNoteId === item.activityId ? (
                                              <Loader2 className="h-3 w-3 animate-spin" />
                                            ) : (
                                              <Pin className={`h-3 w-3 ${item.isPinned ? "fill-current" : ""}`} />
                                            )}
                                          </button>
                                        </SystemTooltip>
                                        <SystemTooltip content="Editar anotação">
                                          <button
                                            type="button"
                                            onClick={() => handleStartEditNote(item.activityId!, item.description || "")}
                                            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/60 hover:text-foreground hover:bg-muted/70 transition-colors cursor-pointer"
                                            aria-label="Editar anotação"
                                          >
                                            <Pencil className="h-3 w-3" />
                                          </button>
                                        </SystemTooltip>
                                      </div>
                                    )}
                                    <div className="flex items-center gap-1.5">
                                      <Clock className="h-3 w-3 opacity-60" />
                                      <span>
                                        {Number.isFinite(item.date.getTime()) ? item.date.toLocaleDateString("pt-BR", {
                                          day: "2-digit",
                                          month: "2-digit",
                                          year: "numeric",
                                          hour: "2-digit",
                                          minute: "2-digit",
                                        }) : "Data não informada"}
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                {/* Corpo do balão / Descrição */}
                                {item.marketingEvent && <div className="mt-2 pl-9 space-y-2">
                                  {item.marketingEvent.links.map((url: string)=><a key={url} href={url} target="_blank" rel="noopener noreferrer" className="block text-xs text-primary break-all">{url}</a>)}
                                  {item.marketingEvent.deals.map((link: { id: string; title: string })=>(
                                    <a
                                      key={link.id}
                                      href={`/crm/deals/${encodeURIComponent(link.id)}`}
                                      onClick={(e) => {
                                        if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                                          e.preventDefault();
                                          if (link.id !== dealId) handleOpenRelatedDeal(link.id);
                                        }
                                      }}
                                      className="block text-xs font-semibold text-primary"
                                    >
                                      {link.id === dealId ? "Esta negociação" : "Abrir negociação"}: {link.title}
                                    </a>
                                  ))}
                                  <details className="text-xs"><summary className="cursor-pointer text-primary">Detalhes da conversão/evento</summary><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-[11px] mt-2">{JSON.stringify(item.marketingEvent.webhookRaw ? { evento: item.marketingEvent.raw, avisoRecebido: item.marketingEvent.webhookRaw } : item.marketingEvent.raw, null, 2)}</pre></details>
                                </div>}
                                {item.conversationWindow24h ? (
                                  <div className="mt-2.5 ml-9 rounded-lg border border-border/80 bg-muted/20 p-3 space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary">
                                          <MessageSquare className="h-3 w-3" />
                                          {item.conversationWindow24h.messagesCount}{" "}
                                          {item.conversationWindow24h.messagesCount === 1
                                            ? "mensagem no ciclo de 24h"
                                            : "mensagens no ciclo de 24h"}
                                        </span>
                                        {item.conversationWindow24h.mediaCount > 0 && (
                                          <span className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                                            <Paperclip className="h-3 w-3" />
                                            {item.conversationWindow24h.mediaCount}{" "}
                                            {item.conversationWindow24h.mediaCount === 1
                                              ? "mídia enviada"
                                              : "mídias enviadas"}
                                          </span>
                                        )}
                                      </div>
                                      <AppNavLink
                                        href={buildTabHref("conversations")}
                                        onNavigate={() => {
                                          setActiveTab("conversations");
                                          setMobileSection("workspace");
                                        }}
                                        className="inline-flex items-center gap-1 text-[11px] font-bold text-primary hover:underline cursor-pointer"
                                      >
                                        <span>Abrir na aba Conversas</span>
                                        <ExternalLink className="h-3 w-3" />
                                      </AppNavLink>
                                    </div>
                                    {item.conversationWindow24h.lastMessagePreview && (
                                      <p className="text-xs text-muted-foreground leading-relaxed break-words">
                                        <span className="font-semibold text-foreground/80">
                                          Última mensagem:{" "}
                                        </span>
                                        {item.conversationWindow24h.lastMessagePreview}
                                      </p>
                                    )}
                                  </div>
                                ) : item.isNote ? (
                                  editingNoteId === item.activityId && item.activityId ? (
                                    renderInlineNoteEditEditor(item.activityId, item.editHistory)
                                  ) : (
                                    (item.description || (item.editHistory && item.editHistory.length > 0)) && (
                                      <div className="mt-3 rounded-sm border border-primary/20 bg-primary/[0.03] p-3.5 text-xs text-foreground leading-relaxed font-normal break-words shadow-2xs">
                                        {item.description ? renderMarkdownContent(item.description) : null}
                                        {renderNoteEditHistory(item.editHistory)}
                                      </div>
                                    )
                                  )
                                ) : (
                                  item.description && (
                                    <div className="mt-2 text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap pl-9 break-words">
                                      {renderCrmMediaOrTextContent(item.description)}
                                    </div>
                                  )
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-center py-10 text-xs text-muted-foreground/60 italic">
                        Nenhum registro histórico acumulado para este card ainda.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
          </>
        )}
      </div>

      {deal?.accountId && (
        <AccountDetailModal
          accountId={deal.accountId}
          isOpen={isAccountDetailOpen}
          onClose={() => setIsAccountDetailOpen(false)}
          onAccountUpdated={() => loadDealDetail(true)}
          onOpenDeal={(targetDealId) => {
            setIsAccountDetailOpen(false);
            handleOpenRelatedDeal(targetDealId);
          }}
          onOpenChat={(convId) => {
            setIsAccountDetailOpen(false);
            onOpenConversation(convId);
          }}
        />
      )}

      {/* Visualizador Universal de Arquivos e Documentos */}
      <DealFilePreviewModal
        file={previewFile}
        isOpen={isPreviewOpen}
        onClose={() => {
          setIsPreviewOpen(false);
          setPreviewFile(null);
        }}
        onDelete={handleDeleteFile}
      />

      {/* Modal Criar / Editar Tarefa */}
      <CreateTaskModal
        isOpen={isCreateTaskModalOpen}
        onClose={() => {
          setIsCreateTaskModalOpen(false);
          setEditingDealTask(null);
        }}
        dealId={deal?.id}
        dealTitle={deal?.title}
        accountId={deal?.accountId || deal?.account?.id}
        accountName={deal?.account?.name}
        operators={taskModalOperators}
        currentOperatorId={
          deal?.operatorId ||
          (deal as any)?.ownerId ||
          operatorProfile?.id ||
          chatContext?.currentOperatorId ||
          undefined
        }
        editingTask={editingDealTask}
        onTaskCreated={() => {
          setEditingDealTask(null);
          loadDealDetail(true);
        }}
      />

      {/* Modal de Funcionalidade Em Desenvolvimento (E-mail / Questionários) */}
      <AnimatePresence>
        {devFeatureModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[10060] flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
            onClick={() => setDevFeatureModal(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 10 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-3xl border border-border bg-card shadow-2xl overflow-hidden"
            >
              <div className="px-6 py-5 border-b border-border flex items-center justify-between bg-primary/5">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/15 text-primary border border-primary/25">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-extrabold text-foreground">
                      Em desenvolvimento
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      Módulo de {devFeatureModal}
                    </p>
                  </div>
                </div>
                <SystemTooltip content="Fechar">
                  <button
                    type="button"
                    onClick={() => setDevFeatureModal(null)}
                    className="grid h-8 w-8 place-items-center rounded-full hover:bg-muted text-muted-foreground transition cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </SystemTooltip>
              </div>
              <div className="p-6 space-y-3 text-center">
                <p className="text-xs text-foreground font-semibold">
                  A aba de <strong>{devFeatureModal}</strong> está atualmente <strong>Em desenvolvimento</strong>.
                </p>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  Em breve esta funcionalidade estará liberada para uso direto dentro da ficha da negociação.
                </p>
              </div>
              <div className="px-6 py-4 bg-muted/30 border-t border-border flex justify-end">
                <button
                  type="button"
                  onClick={() => setDevFeatureModal(null)}
                  className="rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground px-5 py-2 text-xs font-bold shadow-xs transition cursor-pointer"
                >
                  Entendi
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Gerar Oportunidade Comercial a partir do Chamado Pós-Venda / Suporte */}
      <Dialog open={isConvertModalOpen} onOpenChange={(open) => !convertingToCommercial && setIsConvertModalOpen(open)}>
        <DialogContent className="max-w-md bg-card">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <ArrowUpRight className="h-4 w-4 text-primary" />
              Gerar Oportunidade Comercial
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmitConvertToCommercial} className="space-y-3.5 text-xs">
            <p className="text-muted-foreground leading-relaxed">
              Cria um novo negócio no funil comercial mantendo o vínculo com este chamado{" "}
              {deal?.protocolNumber ? <strong>#{deal.protocolNumber}</strong> : null}, copiando empresa, contatos e conversa ativa.
            </p>

            <div className="space-y-1">
              <label className="font-semibold text-foreground block">Funil comercial de destino *</label>
              <Select
                value={convertTargetPipelineId}
                onValueChange={(pipeId) => {
                  setConvertTargetPipelineId(pipeId);
                  const found = commercialTargetPipelines.find((p) => p.id === pipeId);
                  const st = [...(found?.stages || found?.allStages || [])].sort(
                    (a: any, b: any) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0),
                  );
                  setConvertTargetStageId(st[0]?.id || "");
                }}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="Selecione o funil comercial" />
                </SelectTrigger>
                <SelectContent>
                  {commercialTargetPipelines.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {(() => {
              const chosen = commercialTargetPipelines.find((p) => p.id === convertTargetPipelineId);
              const targetStages = [...(chosen?.stages || chosen?.allStages || [])].sort(
                (a: any, b: any) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0),
              );
              return targetStages.length > 0 ? (
                <div className="space-y-1">
                  <label className="font-semibold text-foreground block">Etapa inicial</label>
                  <Select value={convertTargetStageId} onValueChange={setConvertTargetStageId}>
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue placeholder="Selecione a etapa" />
                    </SelectTrigger>
                    <SelectContent>
                      {targetStages.map((s: any) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null;
            })()}

            <label className="block space-y-1 font-semibold">
              Título da oportunidade *
              <input
                required
                value={convertTitle}
                onChange={(ev) => setConvertTitle(ev.target.value)}
                placeholder="Ex: Venda de peça / Upgrade de máquina"
                className="h-9 w-full rounded-lg border border-input bg-background px-3 font-normal"
              />
            </label>

            <div className="space-y-1">
              <label className="font-semibold text-foreground block">Vendedor responsável (opcional)</label>
              <Select value={convertOperatorId} onValueChange={setConvertOperatorId}>
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="Sem vendedor definido" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Sem vendedor definido (fila comercial)</SelectItem>
                  {Array.from(operatorsMap.entries()).map(([id, name]) => (
                    <SelectItem key={id} value={id}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <label className="block space-y-1 font-semibold">
              Contexto para o comercial (opcional)
              <textarea
                rows={2}
                value={convertNote}
                onChange={(ev) => setConvertNote(ev.target.value)}
                placeholder="Descreva a peça solicitada, orçamento desejado ou dor identificada no suporte..."
                className="w-full resize-none rounded-lg border border-input bg-background p-2 font-normal"
              />
            </label>

            <DialogFooter className="pt-2 border-t border-border flex justify-end gap-2">
              <button
                type="button"
                disabled={convertingToCommercial}
                onClick={() => setIsConvertModalOpen(false)}
                className="rounded-lg border border-border px-3 py-2 font-semibold text-muted-foreground hover:bg-muted cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={convertingToCommercial || !convertTargetPipelineId || !convertTitle.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 font-bold text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {convertingToCommercial ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ArrowUpRight className="h-3.5 w-3.5" />
                )}
                Criar oportunidade
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal de Celebração de Venda Realizada */}
      <SaleCelebrationModal
        data={celebrationData}
        onClose={() => setCelebrationData(null)}
      />

      {/* Modal Obrigatório de Confirmação de Conclusão de Tarefa */}
      <AnimatePresence>
        {activityToCompleteConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
            onClick={() => !isConfirmingActivityComplete && setActivityToCompleteConfirm(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 12 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-3xl bg-card border border-border shadow-2xl overflow-hidden"
            >
              <div className="px-6 py-5 border-b border-border flex items-center justify-between bg-primary/5">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/15 text-primary">
                    <CheckCircle2 className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-extrabold text-foreground">
                      Concluir Tarefa?
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      Confirme a conclusão desta atividade comercial
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isConfirmingActivityComplete}
                  onClick={() => setActivityToCompleteConfirm(null)}
                  className="grid h-8 w-8 place-items-center rounded-full hover:bg-muted text-muted-foreground transition cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="p-6 space-y-3.5">
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Finalizar a tarefa <strong className="text-foreground">"{activityToCompleteConfirm.title}"</strong>? Após concluída, ela não poderá ser reativada.
                </p>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-foreground">
                      Anotação / Observação
                    </label>
                    <span className="text-[10px] font-semibold uppercase text-muted-foreground">
                      Opcional
                    </span>
                  </div>
                  <textarea
                    rows={3}
                    autoFocus
                    disabled={isConfirmingActivityComplete}
                    value={modalCompletionNote}
                    onChange={(e) => setModalCompletionNote(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                        e.preventDefault();
                        void confirmCompleteActivity();
                      }
                    }}
                    placeholder="Adicione uma observação sobre a conclusão desta tarefa (opcional)..."
                    className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:border-primary resize-none"
                  />
                </div>
              </div>
              <div className="px-6 py-4 bg-muted/30 border-t border-border flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={isConfirmingActivityComplete}
                  onClick={() => {
                    setActivityToCompleteConfirm(null);
                    setModalCompletionNote("");
                  }}
                  className="rounded-xl border border-border px-4 py-2 text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-card transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={isConfirmingActivityComplete}
                  onClick={confirmCompleteActivity}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground px-4 py-2 text-xs font-bold shadow-sm transition cursor-pointer disabled:opacity-60"
                >
                  {isConfirmingActivityComplete ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  Salvar e concluir
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Drawer Lateral de Adicionar/Vincular/Editar Contato ao Negócio */}
      {deal && (
        <DealAddContactDrawer
          isOpen={isAddContactDrawerOpen}
          onClose={() => {
            setIsAddContactDrawerOpen(false);
            setEditingContactIdForDrawer(null);
          }}
          dealId={deal.id}
          accountId={deal.accountId}
          currentAccountName={deal.account?.name || null}
          linkedContacts={deal.contacts || []}
          initialEditContactId={editingContactIdForDrawer}
          requiredMode={isMissingRequiredContact}
          onContactLinked={async () => {
            await loadDealDetail(true);
            onDealUpdated();
          }}
        />
      )}

      {/* Drawer Lateral de Vincular/Criar/Editar Empresa do Negócio */}
      {deal && (
        <DealLinkAccountDrawer
          isOpen={isLinkAccountDrawerOpen}
          onClose={() => setIsLinkAccountDrawerOpen(false)}
          dealId={deal.id}
          currentAccount={deal.account || null}
          initialMode={linkAccountDrawerMode}
          onAccountChanged={async () => {
            await loadDealDetail(true);
            onDealUpdated();
          }}
        />
      )}

      {/* Modal de confirmação de envio para etapa/funil sem visibilidade */}
      {pendingHiddenTransfer && deal && (
        <HiddenStageTransferDialog
          isOpen={true}
          dealTitle={deal.title || "Negociação"}
          targetStageName={pendingHiddenTransfer.stageName}
          targetPipelineName={pendingHiddenTransfer.pipelineName}
          requiresReassignment={pendingHiddenTransfer.requiresReassignment}
          requireTransferReason={isManualTransferReasonRequired(
            chatContext?.tenant || deal?.tenantId,
          )}
          currentOperatorId={pendingHiddenTransfer.currentOperatorId}
          operators={
            operators.length > 0
              ? operators
              : Array.from(operatorsMap.entries()).map(([id, name]) => ({ id, name }))
          }
          loading={savingHiddenTransfer}
          onCancel={() => {
            if (!savingHiddenTransfer) setPendingHiddenTransfer(null);
          }}
          onConfirm={handleConfirmHiddenTransfer}
        />
      )}

      {/* Modal R5: Motivo obrigatório ao transferir responsável do card */}
      {pendingOwnerTransfer && deal && (
        <DealOwnerTransferDialog
          open={true}
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !savingOwnerTransfer) setPendingOwnerTransfer(null);
          }}
          title="Transferir Responsável da Negociação"
          itemLabel={deal.title || "Negociação"}
          fromOperatorName={pendingOwnerTransfer.fromOperatorName}
          toOperatorName={pendingOwnerTransfer.toOperatorName}
          submitting={savingOwnerTransfer}
          onConfirm={async ({ transferReasonCode, transferReasonText }) => {
            setSavingOwnerTransfer(true);
            try {
              const ok = await updateDeal({
                operatorId: pendingOwnerTransfer.targetOperatorId,
                transferReasonCode,
                transferReasonText,
              });
              if (ok) {
                setPendingOwnerTransfer(null);
              }
            } finally {
              setSavingOwnerTransfer(false);
            }
          }}
        />
      )}

      {canSendSupervisorWhisper && deal && (
        <SupervisorWhisperModal
          open={isWhisperModalOpen}
          onClose={handleCloseWhisperModal}
          source="ui_crm"
          defaultOperatorId={deal.operatorId || null}
          defaultDeal={whisperDefaultDeal}
        />
      )}

      {canDuplicateDeal && deal && (
        <DuplicateDealDialog
          isOpen={isDuplicateModalOpen}
          deal={{
            id: deal.id,
            title: deal.title || "Negociação",
            pipelineId: deal.pipelineId || deal.pipeline?.id,
            stageId: deal.stageId || deal.stage?.id,
            operatorId: deal.operatorId || null,
            account: deal.account ? { name: deal.account.name } : null,
          }}
          pipelines={
            availablePipelines.filter((p) => p.isVisible !== false && Array.isArray(p.stages) && p.stages.length > 0)
              .length > 0
              ? availablePipelines
                  .filter((p) => p.isVisible !== false && Array.isArray(p.stages) && p.stages.length > 0)
                  .map((p) => ({ id: p.id, name: p.name, stages: p.stages || [] }))
              : undefined
          }
          defaultOpenAfter={true}
          onClose={() => setIsDuplicateModalOpen(false)}
          onDuplicated={(newDeal, { openAfter }) => {
            onDealUpdated();
            if (openAfter && newDeal?.id && onOpenDeal) {
              onOpenDeal(newDeal.id);
            } else {
              void loadDealDetail(true);
            }
          }}
        />
      )}

      {canDeleteDeal && deal && (
        <DeleteDealDialog
          isOpen={isDeleteModalOpen}
          deal={{
            id: deal.id,
            title: deal.title || "Negociação",
            status: deal.status,
            account: deal.account ? { name: deal.account.name } : null,
          }}
          onClose={() => setIsDeleteModalOpen(false)}
          onDeleted={(deletedId) => {
            invalidateDealCache(deletedId);
            window.dispatchEvent(new Event("crm-deals-changed"));
            onDealUpdated();
            onClose();
          }}
        />
      )}
    </div>
  );
}
