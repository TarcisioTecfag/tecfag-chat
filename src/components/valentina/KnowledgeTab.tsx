// ══════════════════════════════════════════════════════════════════════════════
// 📚 KNOWLEDGE BASE TAB — Gerenciamento de arquivos e pastas da Valentina
// ══════════════════════════════════════════════════════════════════════════════

import React, { useState, useRef, useCallback, useMemo } from "react";
import { 
  Folder, FolderPlus, FolderUp, Edit3, Trash2, ChevronDown, ChevronRight,
  Brain, Paperclip, UploadCloud, FileText, Image as ImageIcon, Check, X,
  Eye, Sparkles, BookOpen, Loader2, ListChecks, Lightbulb, Search
} from "lucide-react";
import { useChat } from "@/hooks/useChatState";
import { getAiPersona } from "@/lib/ai-persona";
import { SystemTooltip } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { 
  Folder as FolderType, 
  KnowledgeFile as FileType,
} from "./valentina-mock-data";

function MoveFolderParentPopover({
  currentFolder,
  folders,
  onMove,
}: {
  currentFolder: FolderType;
  folders: FolderType[];
  onMove: (folderId: string, targetParentId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const parentFolder = folders.find((f) => f.id === currentFolder.parentId);
  const availableTargets = folders.filter((f) => f.id !== currentFolder.id);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SystemTooltip content="Alterar pasta pai deste diretório">
        <PopoverTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-[10px] bg-muted/70 hover:bg-muted border border-border rounded-lg px-2 py-0.5 text-foreground font-semibold transition cursor-pointer"
          >
            <Folder className="h-3 w-3 text-primary shrink-0" />
            <span className="truncate max-w-[140px]">
              {parentFolder ? `Dentro de: ${parentFolder.name}` : "Pasta na Raiz"}
            </span>
            <ChevronDown className="h-2.5 w-2.5 opacity-60 shrink-0" />
          </button>
        </PopoverTrigger>
      </SystemTooltip>
      <PopoverContent align="start" className="w-56 p-1.5 bg-popover border-border rounded-xl shadow-2xl">
        <div className="max-h-56 overflow-y-auto scrollbar-thin space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onMove(currentFolder.id, null);
              setOpen(false);
            }}
            className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
              !currentFolder.parentId
                ? "bg-primary/15 text-primary"
                : "text-foreground hover:bg-muted/70"
            }`}
          >
            <span className="truncate">Pasta na Raiz</span>
            {!currentFolder.parentId && <Check className="h-3 w-3 shrink-0" />}
          </button>
          {availableTargets.map((f) => {
            const isSelected = currentFolder.parentId === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => {
                  onMove(currentFolder.id, f.id);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                  isSelected
                    ? "bg-primary/15 text-primary font-bold"
                    : "text-foreground hover:bg-muted/70"
                }`}
              >
                <span className="truncate">Dentro de: {f.name}</span>
                {isSelected && <Check className="h-3 w-3 shrink-0" />}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function MoveFileToFolderPopover({
  file,
  folders,
  onMove,
}: {
  file: FileType;
  folders: FolderType[];
  onMove: (fileId: string, targetFolderId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const currentFolder = folders.find((f) => f.id === file.folderId);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SystemTooltip content="Mover arquivo para outra pasta">
        <PopoverTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-[10px] bg-muted/60 hover:bg-muted border border-border rounded-lg px-2 py-1 min-h-9 md:min-h-0 text-foreground font-semibold transition cursor-pointer max-w-[135px]"
          >
            <Folder className="h-3 w-3 text-primary shrink-0" />
            <span className="truncate">{currentFolder?.name || "Pasta"}</span>
            <ChevronDown className="h-2.5 w-2.5 opacity-60 shrink-0" />
          </button>
        </PopoverTrigger>
      </SystemTooltip>
      <PopoverContent align="end" className="w-56 p-1.5 bg-popover border-border rounded-xl shadow-2xl">
        <div className="px-2 py-1 text-[9px] font-black uppercase tracking-wider text-muted-foreground border-b border-border/50 mb-1">
          Mover para pasta
        </div>
        <div className="max-h-56 overflow-y-auto scrollbar-thin space-y-0.5">
          {folders.map((f) => {
            const isSelected = file.folderId === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => {
                  onMove(file.id, f.id);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                  isSelected
                    ? "bg-primary/15 text-primary font-bold"
                    : "text-foreground hover:bg-muted/70"
                }`}
              >
                <span className="flex items-center gap-1.5 truncate">
                  <Folder className="h-3 w-3 shrink-0 opacity-70" />
                  <span className="truncate">{f.name}</span>
                </span>
                {isSelected && <Check className="h-3 w-3 shrink-0" />}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface UploadQueueItem {
  file: File;
  status: "pending" | "uploading" | "done" | "error";
  progress: number;
  error?: string;
}

export function KnowledgeTab() {
  const { setSelectedChatId, setActiveView, tenant } = useChat();
  const persona = getAiPersona(tenant || "valem");

  // ── States ──────────────────────────────────────────────────────────────────
  const [folders, setFolders] = useState<FolderType[]>([]);
  const [files, setFiles] = useState<FileType[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(new Set());
  const [isLoadingFolders, setIsLoadingFolders] = useState(true);
  const [previewFile, setPreviewFile] = useState<FileType | null>(null);
  
  // Modals / Criação / Edição
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState("");
  
  // Drag & Drop
  const [draggedFolderId, setDraggedFolderId] = useState<string | null>(null);
  const [draggedFileId, setDraggedFileId] = useState<string | null>(null);
  
  // Upload — Fila de Múltiplos Arquivos
  const [uploadMode, setUploadMode] = useState<"embeddings" | "real">("embeddings");
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [isQueueRunning, setIsQueueRunning] = useState(false);
  const [dragOverZone, setDragOverZone] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const queueRunningRef = useRef(false);

  // Preview de imagem real (Formato Real)
  const [previewImageFile, setPreviewImageFile] = useState<FileType | null>(null);
  // Content carregado sob demanda (Ver RAG / Ver Foto) — não vem mais na listagem
  const [loadingContentId, setLoadingContentId] = useState<string | null>(null);
  const [loadedContent, setLoadedContent] = useState<Record<string, string>>({});
  // Paginação e busca local dentro da pasta selecionada para performance instantânea
  const FILES_BATCH_SIZE = 60;
  const [folderFileSearch, setFolderFileSearch] = useState("");
  const [visibleFilesLimit, setVisibleFilesLimit] = useState(FILES_BATCH_SIZE);
  const [mobileFoldersOpen, setMobileFoldersOpen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false
  );

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia("(max-width: 767px)");
    const handleChange = (ev: MediaQueryListEvent) => setIsMobileViewport(ev.matches);
    setIsMobileViewport(mql.matches);
    mql.addEventListener("change", handleChange);
    return () => mql.removeEventListener("change", handleChange);
  }, []);

  React.useEffect(() => {
    setVisibleFilesLimit(FILES_BATCH_SIZE);
    setFolderFileSearch("");
  }, [selectedFolderId]);

  const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "";

  /** Busca o `content` de um arquivo específico sob demanda (Ver RAG ou Ver Foto). */
  async function fetchFileContent(fileId: string): Promise<string> {
    if (loadedContent[fileId] !== undefined) return loadedContent[fileId];
    setLoadingContentId(fileId);
    try {
      const res = await fetch(
        `${BACKEND_URL}/api/valentina/knowledge?tenantId=${tenant || "valem"}&action=getContent&fileId=${fileId}`
      );
      const data = await res.json();
      const c = data.content || "";
      setLoadedContent((prev) => ({ ...prev, [fileId]: c }));
      return c;
    } catch {
      return "";
    } finally {
      setLoadingContentId(null);
    }
  }


  // ── Carregar Dados Reais da API no Inicio ─────────────────────────────────
  React.useEffect(() => {
    setIsLoadingFolders(true);
    fetch(`${BACKEND_URL}/api/valentina/knowledge?tenantId=${tenant || "valem"}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.folders) {
          setFolders(data.folders);
          // Expande todas as pastas que possuem filhos ou são raiz por padrão
          const expanded = new Set<string>();
          data.folders.forEach((f: FolderType) => {
            if (f.parentId === null) expanded.add(f.id);
            if (f.parentId) expanded.add(f.parentId);
          });
          setExpandedFolderIds(expanded);
        }
        if (data.files) setFiles(data.files);
        if (data.folders && data.folders.length > 0) {
          setSelectedFolderId(data.folders[0].id);
        }
      })
      .catch((err) => console.warn("[KnowledgeTab] Erro ao carregar do servidor:", err))
      .finally(() => setIsLoadingFolders(false));
  }, [tenant]);

  const toggleFolderExpanded = (folderId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setExpandedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  };

  // ── Operações de Pasta ──────────────────────────────────────────────────────
  
  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return;
    const newId = `f-${Date.now()}`;
    const newFolder: FolderType = {
      id: newId,
      name: newFolderName,
      parentId: selectedFolderId,
    };

    setFolders((prev) => [...prev, newFolder]);
    if (selectedFolderId) {
      setExpandedFolderIds((prev) => new Set(prev).add(selectedFolderId));
    }
    setNewFolderName("");
    setIsCreatingFolder(false);
    setSelectedFolderId(newId);
    setMobileFoldersOpen(false);

    try {
      await fetch(`${BACKEND_URL}/api/valentina/knowledge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: tenant || "valem",
          action: "create_folder",
          id: newId,
          name: newFolderName,
          parentId: selectedFolderId,
        }),
      });
    } catch (err) {
      console.error("[KnowledgeTab] Erro ao criar pasta na API:", err);
    }
  };

  const handleRenameFolder = async (id: string) => {
    if (!editingFolderName.trim()) return;
    setFolders((prev) =>
      prev.map((f) => (f.id === id ? { ...f, name: editingFolderName } : f))
    );
    const targetFolder = folders.find((f) => f.id === id);
    setEditingFolderId(null);
    setEditingFolderName("");

    try {
      await fetch(`${BACKEND_URL}/api/valentina/knowledge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: tenant || "valem",
          action: "update_folder",
          id,
          name: editingFolderName,
          parentId: targetFolder?.parentId || null,
        }),
      });
    } catch (err) {
      console.error("[KnowledgeTab] Erro ao renomear pasta na API:", err);
    }
  };

  const handleDeleteFolder = async (id: string) => {
    if (!confirm("Tem certeza que deseja excluir esta pasta e todos os seus arquivos?")) return;
    
    const getDescendants = (folderId: string): string[] => {
      const children = folders.filter((f) => f.parentId === folderId);
      return [folderId, ...children.flatMap((c) => getDescendants(c.id))];
    };

    const foldersToDelete = getDescendants(id);

    setFolders((prev) => prev.filter((f) => !foldersToDelete.includes(f.id)));
    setFiles((prev) => prev.filter((file) => !foldersToDelete.includes(file.folderId)));
    
    if (selectedFolderId && foldersToDelete.includes(selectedFolderId)) {
      setSelectedFolderId(null);
    }

    try {
      await fetch(`${BACKEND_URL}/api/valentina/knowledge?type=folder&id=${id}`, {
        method: "DELETE",
      });
    } catch (err) {
      console.error("[KnowledgeTab] Erro ao deletar pasta na API:", err);
    }
  };

  // ── Drag and Drop Nativo com Persistência no Banco ──────────────────────────

  const isAncestor = (targetId: string, folderId: string): boolean => {
    let current = folders.find((f) => f.id === targetId);
    while (current) {
      if (current.parentId === folderId) return true;
      current = current.parentId ? folders.find((f) => f.id === current!.parentId) : undefined;
    }
    return false;
  };

  const handleFolderDragStart = (e: React.DragEvent, id: string) => {
    setDraggedFolderId(id);
    setDraggedFileId(null);
    e.dataTransfer.setData("text/plain", id);
  };

  const handleFileDragStart = (e: React.DragEvent, id: string) => {
    setDraggedFileId(id);
    setDraggedFolderId(null);
    e.dataTransfer.setData("text/plain", id);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleFolderDrop = async (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    
    if (draggedFolderId) {
      if (draggedFolderId === targetId || isAncestor(targetId, draggedFolderId)) return;
      const folderId = draggedFolderId;
      const folderToMove = folders.find((f) => f.id === folderId);

      setFolders((prev) =>
        prev.map((f) => (f.id === folderId ? { ...f, parentId: targetId } : f))
      );
      setExpandedFolderIds((prev) => new Set(prev).add(targetId));
      setDraggedFolderId(null);

      // Persistir mudança de hierarquia de pasta na API
      try {
        await fetch(`${BACKEND_URL}/api/valentina/knowledge`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: tenant || "valem",
            action: "update_folder",
            id: folderId,
            name: folderToMove?.name || "Pasta",
            parentId: targetId,
          }),
        });
      } catch (err) {
        console.error("[KnowledgeTab] Erro ao salvar movimentação de pasta na API:", err);
      }
    } else if (draggedFileId) {
      const fileId = draggedFileId;
      setFiles((prev) =>
        prev.map((file) => (file.id === fileId ? { ...file, folderId: targetId } : file))
      );
      setDraggedFileId(null);

      // Persistir mudança de pasta do arquivo na API
      try {
        await fetch(`${BACKEND_URL}/api/valentina/knowledge`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: tenant || "valem",
            action: "move_file",
            id: fileId,
            folderId: targetId,
          }),
        });
      } catch (err) {
        console.error("[KnowledgeTab] Erro ao salvar movimentação de arquivo na API:", err);
      }
    }
  };

  const handleRootDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    if (draggedFolderId) {
      const folderId = draggedFolderId;
      const folderToMove = folders.find((f) => f.id === folderId);

      setFolders((prev) =>
        prev.map((f) => (f.id === folderId ? { ...f, parentId: null } : f))
      );
      setDraggedFolderId(null);

      // Persistir mudança para a raiz na API
      try {
        await fetch(`${BACKEND_URL}/api/valentina/knowledge`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: tenant || "valem",
            action: "update_folder",
            id: folderId,
            name: folderToMove?.name || "Pasta",
            parentId: null,
          }),
        });
      } catch (err) {
        console.error("[KnowledgeTab] Erro ao mover pasta para raiz na API:", err);
      }
    }
  };

  const handleMoveFileToFolder = async (fileId: string, targetFolderId: string) => {
    if (!targetFolderId) return;
    setFiles((prev) =>
      prev.map((file) => (file.id === fileId ? { ...file, folderId: targetFolderId } : file))
    );
    try {
      await fetch(`${BACKEND_URL}/api/valentina/knowledge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: tenant || "valem",
          action: "move_file",
          id: fileId,
          folderId: targetFolderId,
        }),
      });
    } catch (err) {
      console.error("[KnowledgeTab] Erro ao mover arquivo na API:", err);
    }
  };

  const handleMoveFolderToParent = async (folderId: string, targetParentId: string | null) => {
    if (folderId === targetParentId) return;
    const folderToMove = folders.find((f) => f.id === folderId);
    if (!folderToMove) return;

    setFolders((prev) =>
      prev.map((f) => (f.id === folderId ? { ...f, parentId: targetParentId } : f))
    );
    if (targetParentId) {
      setExpandedFolderIds((prev) => new Set(prev).add(targetParentId));
    }
    try {
      await fetch(`${BACKEND_URL}/api/valentina/knowledge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: tenant || "valem",
          action: "update_folder",
          id: folderId,
          name: folderToMove.name || "Pasta",
          parentId: targetParentId,
        }),
      });
    } catch (err) {
      console.error("[KnowledgeTab] Erro ao mover pasta na API:", err);
    }
  };

  // ── Upload de Pasta Completa (com hierarquia e deduplicação inteligente VTEX) ──

  const handleFolderUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;

    const rawFiles = Array.from(e.target.files).filter((f) => {
      const lower = f.name.toLowerCase();
      if (lower === "thumbs.db" || lower === ".ds_store" || lower === "desktop.ini") return false;
      const ext = lower.split(".").pop() || "";
      return [
        "pdf",
        "doc",
        "docx",
        "png",
        "jpg",
        "jpeg",
        "gif",
        "webp",
        "txt",
        "md",
        "json",
        "csv",
        "xlsx",
        "xls",
      ].includes(ext);
    });
    e.target.value = ""; // reset input

    if (rawFiles.length === 0) return;

    // Detecção inteligente da pasta "FOTOS MAQUINAS VTEX":
    // Se o usuário selecionou a pasta raiz contendo as 3 subpastas ("1 - Por Categoria", "2 - Por Pasta...", "3 - Todas as..."),
    // usamos automaticamente "1 - Por Categoria" para importar apenas as 447 fotos únicas divididas nas 33 categorias!
    const hasPorCategoria = rawFiles.some((f) =>
      (f.webkitRelativePath || "").replace(/\\/g, "/").includes("1 - Por Categoria/")
    );
    const hasMirrors = rawFiles.some((f) => {
      const rel = (f.webkitRelativePath || "").replace(/\\/g, "/");
      return rel.includes("2 - Por Pasta") || rel.includes("3 - Todas as");
    });

    const allFiles =
      hasPorCategoria && hasMirrors
        ? rawFiles.filter((f) =>
            (f.webkitRelativePath || "").replace(/\\/g, "/").includes("1 - Por Categoria/")
          )
        : rawFiles;

    // Se todas as imagens estão sendo importadas, ativa visualmente "Formato Real"
    const allAreImages = allFiles.every((f) => {
      const ext = f.name.split(".").pop()?.toLowerCase() || "";
      return ["png", "jpg", "jpeg", "gif", "webp"].includes(ext);
    });
    if (allAreImages && uploadMode !== "real") {
      setUploadMode("real");
    }

    // Se a pasta selecionada for a pasta padrão "Geral" e estamos subindo múltiplas categorias,
    // criamos as pastas de categoria na raiz (parentId = null) para organização limpa.
    const currentSelectedObj = folders.find((f) => f.id === selectedFolderId);
    const baseParentId =
      !selectedFolderId || currentSelectedObj?.name.toLowerCase() === "geral"
        ? null
        : selectedFolderId;

    // Normaliza os segmentos de pasta de cada arquivo
    const extractNormalizedFolderParts = (file: File): string[] => {
      const rel = (file.webkitRelativePath || "").replace(/\\/g, "/");
      const parts = rel.split("/").filter(Boolean);
      if (parts.length <= 1) return [];

      const folderSegments = parts.slice(0, -1); // remove o nome do arquivo
      // Se contiver "1 - Por Categoria", pega apenas as subpastas abaixo dela (ex: ["Seladoras"])
      const porCatIdx = folderSegments.findIndex((p) => p.includes("1 - Por Categoria"));
      if (porCatIdx !== -1) {
        const afterCat = folderSegments.slice(porCatIdx + 1);
        return afterCat.length > 0 ? afterCat : ["Catálogo de Máquinas"];
      }

      // Se a pasta selecionada tem subpastas (ex: ["Root", "Subpasta"]), usa as subpastas;
      // se os arquivos estão direto na pasta selecionada (ex: ["Seladoras"]), cria a própria pasta ["Seladoras"]
      if (folderSegments.length > 1) {
        return folderSegments.slice(1);
      }
      return folderSegments;
    };

    const folderPathToId = new Map<string, string | null>();
    folderPathToId.set("", baseParentId);

    const folderPaths = new Set<string>();
    for (const file of allFiles) {
      const normParts = extractNormalizedFolderParts(file);
      for (let depth = 1; depth <= normParts.length; depth++) {
        folderPaths.add(normParts.slice(0, depth).join("/"));
      }
    }

    const sortedPaths = Array.from(folderPaths).sort(
      (a, b) => a.split("/").length - b.split("/").length
    );

    let firstCreatedFolderId: string | null = null;

    for (const folderPath of sortedPaths) {
      const parts = folderPath.split("/");
      const folderName = parts[parts.length - 1];
      const parentPath = parts.slice(0, -1).join("/");
      const parentId = folderPathToId.has(parentPath)
        ? folderPathToId.get(parentPath) ?? null
        : baseParentId;

      const requestedId = `f-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      try {
        const res = await fetch(`${BACKEND_URL}/api/valentina/knowledge`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            tenantId: tenant || "valem",
            action: "create_folder",
            id: requestedId,
            name: folderName,
            parentId,
          }),
        });
        const data = await res.json().catch(() => ({}));
        const effectiveId: string = data?.folder?.id || requestedId;
        folderPathToId.set(folderPath, effectiveId);
        if (!firstCreatedFolderId) firstCreatedFolderId = effectiveId;

        setFolders((prev) => {
          if (prev.some((f) => f.id === effectiveId)) return prev;
          return [...prev, { id: effectiveId, name: folderName, parentId }];
        });
        if (parentId) {
          setExpandedFolderIds((prev) => new Set(prev).add(parentId));
        }
      } catch (err) {
        console.error("[KnowledgeTab] Erro ao criar subpasta:", err);
        folderPathToId.set(folderPath, requestedId);
      }
    }

    if (firstCreatedFolderId) {
      setSelectedFolderId(firstCreatedFolderId);
    }

    // Enfileira os arquivos para upload, cada um para sua pasta correta
    const newItems: (UploadQueueItem & { _targetFolderId?: string | null })[] = [];

    for (const file of allFiles) {
      const normParts = extractNormalizedFolderParts(file);
      const fileFolderPath = normParts.join("/");
      const targetFolderId =
        folderPathToId.get(fileFolderPath) || firstCreatedFolderId || selectedFolderId;

      newItems.push({
        file,
        status: "pending",
        progress: 0,
        _targetFolderId: targetFolderId,
      });
    }

    setUploadQueue((prev) => {
      const combined = [...prev, ...newItems];
      setTimeout(() => runUploadQueueWithFolderIds(combined), 0);
      return combined;
    });
  };

  // Versão paralela de alta velocidade do runUploadQueue que respeita _targetFolderId por item
  const runUploadQueueWithFolderIds = useCallback(
    async (queue: (UploadQueueItem & { _targetFolderId?: string | null })[]) => {
      if (queueRunningRef.current) return;
      queueRunningRef.current = true;
      setIsQueueRunning(true);

      const CONCURRENCY = 6;
      let cursor = 0;

      const worker = async () => {
        while (cursor < queue.length) {
          const i = cursor++;
          if (queue[i].status !== "pending") continue;

          setUploadQueue((prev) =>
            prev.map((item, idx) =>
              idx === i ? { ...item, status: "uploading", progress: 40 } : item
            )
          );

          const targetFolderId = (queue[i] as any)._targetFolderId || selectedFolderId;

          try {
            const savedFile = await uploadSingleFileToFolder(queue[i].file, targetFolderId);
            if (savedFile) {
              setFiles((prev) => {
                const exists = prev.some((f) => f.id === savedFile.id);
                if (exists) {
                  return prev.map((f) => (f.id === savedFile.id ? savedFile : f));
                }
                return [...prev, savedFile];
              });
            }
            setUploadQueue((prev) =>
              prev.map((item, idx) =>
                idx === i ? { ...item, status: "done", progress: 100 } : item
              )
            );
          } catch (err: any) {
            setUploadQueue((prev) =>
              prev.map((item, idx) =>
                idx === i
                  ? { ...item, status: "error", progress: 0, error: err.message }
                  : item
              )
            );
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker())
      );

      queueRunningRef.current = false;
      setIsQueueRunning(false);
    },
    [selectedFolderId, uploadMode, BACKEND_URL, tenant]
  );

  // Versão de uploadSingleFile que aceita folderId explícito (imagens SEMPRE em Formato Real)
  const uploadSingleFileToFolder = async (
    fileObj: File,
    folderId: string | null
  ): Promise<FileType | null> => {
    const fileName = fileObj.name;
    const fileSize = fileObj.size;
    const extension = fileName.split(".").pop()?.toLowerCase() || "";

    let type: FileType["type"] = "txt";
    if (extension === "pdf") type = "pdf";
    else if (["doc", "docx"].includes(extension)) type = "word";
    else if (["png", "jpg", "jpeg", "webp", "gif"].includes(extension)) type = "image";

    // Imagens são sempre salvas em Formato Real para exibição no Catálogo e envio no Chat
    const effectiveFormat = type === "image" ? "real" : uploadMode;

    const formattedSize =
      fileSize > 1024 * 1024
        ? `${(fileSize / (1024 * 1024)).toFixed(1)} MB`
        : `${Math.max(1, Math.round(fileSize / 1024))} KB`;

    let fileContent = "";
    let base64Data: string | null = null;

    if (type === "txt" || ["md", "json", "csv", "tsv"].includes(extension)) {
      fileContent = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve((e.target?.result as string) || "");
        reader.onerror = () => resolve("");
        reader.readAsText(fileObj);
      });
    } else {
      base64Data = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
          const res = (e.target?.result as string) || "";
          const commaIdx = res.indexOf(",");
          resolve(commaIdx !== -1 ? res.slice(commaIdx + 1) : res);
        };
        reader.onerror = () => resolve("");
        reader.readAsDataURL(fileObj);
      });
    }

    const res = await fetch(`${BACKEND_URL}/api/valentina/knowledge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        tenantId: tenant || "valem",
        action: "upload_file",
        name: fileName,
        size: formattedSize,
        type,
        format: effectiveFormat,
        folderId,
        content: fileContent || null,
        base64: base64Data,
      }),
    });

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `HTTP ${res.status}`);
    }

    const data = await res.json();
    return data.file || null;
  };

  // ── Operações de Arquivo ─────────────────────────────────────────────────────

  const handleDeleteFile = async (id: string) => {
    setFiles((prev) => prev.filter((file) => file.id !== id));
    try {
      await fetch(`${BACKEND_URL}/api/valentina/knowledge?type=file&id=${id}`, {
        method: "DELETE",
        credentials: "include",
      });
    } catch (err) {
      console.error("[KnowledgeTab] Erro ao deletar arquivo na API:", err);
    }
  };

  // ── Upload em Fila de Múltiplos Arquivos ────────────────────────────────────

  const uploadSingleFile = async (fileObj: File, _queueIdx: number): Promise<FileType | null> => {
    return uploadSingleFileToFolder(fileObj, selectedFolderId);
  };

  const runUploadQueue = useCallback(
    async (queue: UploadQueueItem[]) => {
      if (queueRunningRef.current) return;
      queueRunningRef.current = true;
      setIsQueueRunning(true);

      const CONCURRENCY = 5;
      let cursor = 0;

      const worker = async () => {
        while (cursor < queue.length) {
          const i = cursor++;
          if (queue[i].status !== "pending") continue;

          setUploadQueue((prev) =>
            prev.map((item, idx) =>
              idx === i ? { ...item, status: "uploading", progress: 40 } : item
            )
          );

          try {
            const savedFile = await uploadSingleFile(queue[i].file, i);
            if (savedFile) {
              setFiles((prev) => {
                const exists = prev.some((f) => f.id === savedFile.id);
                if (exists) {
                  return prev.map((f) => (f.id === savedFile.id ? savedFile : f));
                }
                return [...prev, savedFile];
              });
            }
            setUploadQueue((prev) =>
              prev.map((item, idx) =>
                idx === i ? { ...item, status: "done", progress: 100 } : item
              )
            );
          } catch (err: any) {
            setUploadQueue((prev) =>
              prev.map((item, idx) =>
                idx === i
                  ? { ...item, status: "error", progress: 0, error: err.message }
                  : item
              )
            );
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker())
      );

      queueRunningRef.current = false;
      setIsQueueRunning(false);
    },
    [selectedFolderId, uploadMode, BACKEND_URL, tenant]
  );

  const enqueueFiles = useCallback(
    (fileList: FileList | File[]) => {
      if (!selectedFolderId) {
        alert("Por favor, selecione ou crie uma pasta primeiro.");
        return;
      }

      const arr = Array.from(fileList);
      const allAreImages =
        arr.length > 0 &&
        arr.every((f) => {
          const ext = f.name.split(".").pop()?.toLowerCase() || "";
          return ["png", "jpg", "jpeg", "gif", "webp"].includes(ext);
        });
      if (allAreImages && uploadMode !== "real") {
        setUploadMode("real");
      }

      const newItems: UploadQueueItem[] = arr.map((file) => ({
        file,
        status: "pending",
        progress: 0,
      }));

      setUploadQueue((prev) => {
        const combined = [...prev, ...newItems];
        // Dispara a fila com o array combinado atual
        setTimeout(() => runUploadQueue(combined), 0);
        return combined;
      });
    },
    [selectedFolderId, runUploadQueue, uploadMode]
  );

  const clearQueue = () => {
    if (!isQueueRunning) {
      setUploadQueue([]);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      enqueueFiles(e.target.files);
      e.target.value = ""; // Reset input para permitir selecionar os mesmos arquivos novamente
    }
  };

  const handleDropUpload = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverZone(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      enqueueFiles(e.dataTransfer.files);
    }
  };


  // ── Render Helpers ──────────────────────────────────────────────────────────

  // Função recursiva para renderizar pastas em árvore hierárquica com expandir/recolher
  const renderFolders = (parentId: string | null, depth = 0) => {
    const currentFolders = folders.filter((f) => f.parentId === parentId);
    
    return currentFolders.map((folder) => {
      const isSelected = selectedFolderId === folder.id;
      const isEditing = editingFolderId === folder.id;
      const hasChildren = folders.some((f) => f.parentId === folder.id);
      const isExpanded = expandedFolderIds.has(folder.id);

      return (
        <div key={folder.id} className="flex flex-col">
          <div
            draggable
            onDragStart={(e) => handleFolderDragStart(e, folder.id)}
            onDragOver={handleDragOver}
            onDrop={(e) => handleFolderDrop(e, folder.id)}
            style={{ paddingLeft: `${depth * 14 + 10}px` }}
            className={`group flex items-center justify-between py-2 pr-3 rounded-xl transition duration-150 cursor-pointer select-none ${
              isSelected 
                ? "bg-primary-soft text-primary font-bold border-l-2 border-l-primary" 
                : "hover:bg-muted text-foreground/80 hover:text-foreground"
            }`}
            onClick={() => {
              setSelectedFolderId(folder.id);
              setMobileFoldersOpen(false);
            }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {hasChildren ? (
                <SystemTooltip content={isExpanded ? "Recolher subpastas" : "Expandir subpastas"}>
                  <button
                    type="button"
                    aria-label={isExpanded ? `Recolher subpastas de ${folder.name}` : `Expandir subpastas de ${folder.name}`}
                    onClick={(e) => toggleFolderExpanded(folder.id, e)}
                    className="h-8 w-8 md:h-6 md:w-6 inline-flex items-center justify-center -ml-1 rounded-md hover:bg-muted-foreground/15 text-muted-foreground/70 hover:text-foreground transition cursor-pointer shrink-0"
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    )}
                  </button>
                </SystemTooltip>
              ) : (
                <span className="w-5 shrink-0" />
              )}
              <Folder className={`h-4.5 w-4.5 shrink-0 ${isSelected ? "text-primary" : "text-muted-foreground"}`} />
              
              {isEditing ? (
                <input
                  autoFocus
                  type="text"
                  value={editingFolderName}
                  onChange={(e) => setEditingFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleRenameFolder(folder.id);
                    if (e.key === "Escape") setEditingFolderId(null);
                  }}
                  className="bg-card border border-primary text-xs rounded px-1.5 py-0.5 outline-none font-normal text-foreground min-w-0 flex-1"
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span className="text-xs truncate font-medium">{folder.name}</span>
              )}
            </div>

            {/* Ações de Pasta */}
            <div className="opacity-100 md:opacity-0 md:group-hover:opacity-100 flex items-center gap-2 md:gap-1 shrink-0 transition-opacity duration-150">
              {isEditing ? (
                <>
                  <button
                    type="button"
                    aria-label={`Confirmar novo nome da pasta ${folder.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRenameFolder(folder.id);
                    }}
                    className="h-9 w-9 md:h-6 md:w-6 inline-flex items-center justify-center rounded-lg hover:bg-card text-emerald-600 cursor-pointer"
                  >
                    <Check className="h-3.5 w-3.5 md:h-3 md:w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Cancelar renomeação de pasta"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingFolderId(null);
                    }}
                    className="h-9 w-9 md:h-6 md:w-6 inline-flex items-center justify-center rounded-lg hover:bg-card text-red-500 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5 md:h-3 md:w-3" />
                  </button>
                </>
              ) : (
                <>
                  <SystemTooltip content="Renomear pasta">
                    <button
                      type="button"
                      aria-label={`Renomear pasta ${folder.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingFolderId(folder.id);
                        setEditingFolderName(folder.name);
                      }}
                      className="h-9 w-9 md:h-6 md:w-6 inline-flex items-center justify-center rounded-lg hover:bg-card hover:text-foreground text-muted-foreground cursor-pointer"
                    >
                      <Edit3 className="h-3.5 w-3.5 md:h-3 md:w-3" />
                    </button>
                  </SystemTooltip>
                  <SystemTooltip content="Excluir pasta">
                    <button
                      type="button"
                      aria-label={`Excluir pasta ${folder.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteFolder(folder.id);
                      }}
                      className="h-9 w-9 md:h-6 md:w-6 inline-flex items-center justify-center rounded-lg hover:bg-card hover:text-red-500 text-muted-foreground cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5 md:h-3 md:w-3" />
                    </button>
                  </SystemTooltip>
                </>
              )}
            </div>
          </div>

          {/* Subpastas recursivas — apenas renderiza quando a pasta pai estiver expandida */}
          {hasChildren && isExpanded && renderFolders(folder.id, depth + 1)}
        </div>
      );
    });
  };

  const getFileIcon = (type: FileType["type"]) => {
    switch (type) {
      case "pdf":
        return <FileText className="h-5 w-5 text-red-500 shrink-0" />;
      case "word":
        return <FileText className="h-5 w-5 text-blue-500 shrink-0" />;
      case "image":
        return <ImageIcon className="h-5 w-5 text-amber-500 shrink-0" />;
      default:
        return <FileText className="h-5 w-5 text-gray-500 shrink-0" />;
    }
  };

  const currentFolder = folders.find((f) => f.id === selectedFolderId);
  const currentFolderFiles = useMemo(
    () => files.filter((file) => file.folderId === selectedFolderId),
    [files, selectedFolderId]
  );
  const filteredFolderFiles = useMemo(() => {
    const q = folderFileSearch.trim().toLowerCase();
    if (!q) return currentFolderFiles;
    return currentFolderFiles.filter((file) => file.name.toLowerCase().includes(q));
  }, [currentFolderFiles, folderFileSearch]);
  const visibleFolderFiles = useMemo(
    () => filteredFolderFiles.slice(0, visibleFilesLimit),
    [filteredFolderFiles, visibleFilesLimit]
  );

  return (
    <div className="flex flex-col lg:flex-row flex-1 overflow-y-auto lg:overflow-hidden gap-4 min-h-0">
      
      {/* ── SELETOR COMPACTO RECOLHÍVEL DE PASTA NO MOBILE (< md) ────────── */}
      <button
        type="button"
        onClick={() => setMobileFoldersOpen((prev) => !prev)}
        aria-expanded={mobileFoldersOpen}
        aria-label="Alternar lista de pastas da Base de Conhecimento"
        className="md:hidden w-full min-h-11 px-3.5 py-2.5 rounded-2xl bg-muted/25 hover:bg-muted/40 border border-border/80 flex items-center justify-between gap-2 text-left transition cursor-pointer shrink-0 shadow-2xs"
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Folder className="h-4 w-4 text-primary shrink-0" />
          <span className="text-xs font-bold text-foreground truncate">
            Pasta ativa:{" "}
            <span className="text-primary font-extrabold">
              {currentFolder ? currentFolder.name : "Nenhuma"}
            </span>{" "}
            <span className="text-muted-foreground font-semibold">
              ({currentFolderFiles.length} {currentFolderFiles.length === 1 ? "arquivo" : "arquivos"})
            </span>
          </span>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-primary shrink-0 whitespace-nowrap">
          <span>{mobileFoldersOpen ? "Fechar pastas" : "Trocar pasta"}</span>
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform duration-150 ${
              mobileFoldersOpen ? "rotate-180" : ""
            }`}
          />
        </span>
      </button>

      {/* ── PAINEL ESQUERDO: Árvore de Diretórios (Pastas) ───────────────── */}
      <div
        className={`${
          mobileFoldersOpen ? "flex max-h-[340px]" : "hidden"
        } md:flex w-full lg:w-[32%] md:max-h-[260px] lg:max-h-none shrink-0 bg-muted/20 border border-border/80 rounded-2xl flex-col p-4 min-h-0 select-none`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4 pb-2 border-b border-border/60">
          <span className="text-xs font-black uppercase text-muted-foreground select-none">Diretórios</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Subir Pasta */}
            <SystemTooltip content="Importa uma pasta do seu computador mantendo a hierarquia de subpastas">
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                className="flex items-center gap-1.5 min-h-10 md:min-h-7 py-1 px-2.5 rounded-lg bg-muted hover:bg-muted/80 text-foreground/80 hover:text-foreground text-[11px] md:text-[10px] font-extrabold shadow-soft transition cursor-pointer border border-border whitespace-nowrap"
              >
                <FolderUp className="h-3.5 w-3.5 md:h-3 md:w-3 shrink-0" />
                <span>Subir Pasta</span>
              </button>
            </SystemTooltip>
            <input
              ref={folderInputRef}
              type="file"
              className="hidden"
              // @ts-ignore — atributo não-padrão mas suportado por todos os browsers modernos
              webkitdirectory=""
              multiple
              onChange={handleFolderUpload}
            />
            {/* Nova Pasta */}
            <button
              type="button"
              onClick={() => setIsCreatingFolder((v) => !v)}
              className="flex items-center gap-1.5 min-h-10 md:min-h-7 py-1 px-2.5 rounded-lg bg-primary hover:bg-primary/95 text-primary-foreground text-[11px] md:text-[10px] font-extrabold shadow-soft transition cursor-pointer whitespace-nowrap"
            >
              <FolderPlus className="h-3.5 w-3.5 md:h-3 md:w-3 shrink-0" />
              <span>Nova Pasta</span>
            </button>
          </div>
        </div>

        {/* Input de criação rápida de pasta */}
        {isCreatingFolder && (
          <div className="mb-3 p-3 bg-card border border-border rounded-xl flex items-center gap-2 shadow-soft animate-in slide-in-from-top-1 duration-150">
            <input
              autoFocus
              type="text"
              placeholder="Nome da pasta..."
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreateFolder();
                if (e.key === "Escape") setIsCreatingFolder(false);
              }}
              className="flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none border border-border rounded px-2 py-1"
            />
            <button
              onClick={handleCreateFolder}
              className="p-1 rounded bg-primary text-primary-foreground hover:opacity-90 cursor-pointer"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setIsCreatingFolder(false)}
              className="p-1 rounded hover:bg-muted text-muted-foreground cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Lista de Pastas (Draggable Container) — desmonta no mobile fechado para evitar >1.000 nós DOM */}
        <div 
          onDragOver={handleDragOver}
          onDrop={handleRootDrop}
          className="flex-1 overflow-y-auto space-y-0.5 scrollbar-thin pr-1 min-h-0"
        >
          {isLoadingFolders ? (
            <div className="space-y-2 pt-2">
              {[1,2,3].map(i => (
                <div key={i} className="h-8 bg-muted/40 rounded-xl animate-pulse" />
              ))}
            </div>
          ) : folders.filter((f) => f.parentId === null).length === 0 ? (
            <div className="text-center text-muted-foreground text-[11px] py-12">
              Nenhuma pasta criada.
            </div>
          ) : !isMobileViewport || mobileFoldersOpen ? (
            renderFolders(null)
          ) : null}
        </div>
        
        <div className="mt-3 p-2 bg-muted/40 rounded-xl text-[10px] text-muted-foreground flex items-center justify-center gap-1.5 border border-border/50">
          <Lightbulb className="h-3.5 w-3.5 text-primary shrink-0" />
          <span>Dica: Arraste ou use o seletor "Mover" para alterar pastas.</span>
        </div>
      </div>

      {/* ── PAINEL DIREITO: Exploração de Arquivos & Upload ─────────────── */}
      <div className="flex-1 bg-card border border-border rounded-2xl flex flex-col p-4 md:p-5 min-h-[360px] lg:min-h-0">
        
        {/* Cabeçalho da pasta ativa */}
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4 shrink-0 pb-2 border-b border-border/60">
          <div className="min-w-0">
            <h2 className="text-sm font-black text-foreground flex items-center gap-1.5 truncate">
              <Folder className="h-4.5 w-4.5 text-primary shrink-0" />
              <span className="truncate">{currentFolder ? currentFolder.name : "Nenhuma pasta selecionada"}</span>
            </h2>
            <div className="flex flex-wrap items-center gap-2 mt-0.5">
              <p className="text-[10px] text-muted-foreground">
                {currentFolderFiles.length} {currentFolderFiles.length === 1 ? "arquivo" : "arquivos"} nesta pasta
              </p>
              {currentFolder && folders.length > 1 && (
                <MoveFolderParentPopover
                  currentFolder={currentFolder}
                  folders={folders}
                  onMove={handleMoveFolderToParent}
                />
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {currentFolderFiles.length > 5 && (
              <div className="relative w-full sm:w-64">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={folderFileSearch}
                  onChange={(e) => {
                    setFolderFileSearch(e.target.value);
                    setVisibleFilesLimit(FILES_BATCH_SIZE);
                  }}
                  placeholder="Filtrar arquivos..."
                  aria-label="Filtrar arquivos na pasta"
                  className="h-10 md:h-8 w-full sm:w-64 pl-8 pr-8 rounded-xl bg-muted/60 border border-border text-xs md:text-[11px] text-foreground placeholder:text-muted-foreground outline-none focus:border-primary/50"
                />
                {folderFileSearch && (
                  <button
                    type="button"
                    aria-label="Limpar busca de arquivos"
                    onClick={() => setFolderFileSearch("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}

            {/* Formato de Upload selector com harmonia visual */}
            <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl border border-border select-none shrink-0 w-full sm:w-auto">
              <SystemTooltip content={`Salva o arquivo como vetor de IA no cérebro ${persona.gender === "female" ? "da" : "do"} ${persona.name}`}>
                <button
                  type="button"
                  onClick={() => setUploadMode("embeddings")}
                  className={`flex-1 sm:flex-initial justify-center flex items-center gap-1.5 px-3 py-1.5 min-h-10 md:min-h-7 rounded-lg text-[11px] md:text-[10px] font-extrabold transition cursor-pointer whitespace-nowrap ${
                    uploadMode === "embeddings"
                      ? "bg-primary text-primary-foreground shadow-soft"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted"
                  }`}
                >
                  <Brain className="h-3.5 w-3.5 shrink-0" />
                  <span>Embeddings</span>
                </button>
              </SystemTooltip>
              <SystemTooltip content={`Salva o arquivo no formato real (Catálogo, Chat e Triagem) além de extrair texto RAG se for documento`}>
                <button
                  type="button"
                  onClick={() => setUploadMode("real")}
                  className={`flex-1 sm:flex-initial justify-center flex items-center gap-1.5 px-3 py-1.5 min-h-10 md:min-h-7 rounded-lg text-[11px] md:text-[10px] font-extrabold transition cursor-pointer whitespace-nowrap ${
                    uploadMode === "real"
                      ? "bg-primary text-primary-foreground shadow-soft"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted"
                  }`}
                >
                  <Paperclip className="h-3.5 w-3.5 shrink-0" />
                  <span>Formato Real</span>
                </button>
              </SystemTooltip>
            </div>
          </div>
        </div>

        {/* Zona de Drop para upload */}
        {selectedFolderId ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverZone(true);
            }}
            onDragLeave={() => setDragOverZone(false)}
            onDrop={handleDropUpload}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-2xl p-6 text-center flex flex-col items-center justify-center transition cursor-pointer shrink-0 gap-2 ${
              dragOverZone 
                ? "border-primary bg-primary-soft/30" 
                : "border-border hover:border-primary/45 bg-muted/10 hover:bg-muted/20"
            }`}
          >
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.gif,.webp,.txt,.md,.json,.csv,.xlsx,.xls"
              className="hidden"
              multiple
            />
            <UploadCloud className="h-8 w-8 text-muted-foreground/60 animate-bounce duration-1000" />
            <div>
              <p className="text-xs font-bold text-foreground">Toque para selecionar ou arraste arquivos aqui</p>
              <p className="text-[10px] text-muted-foreground mt-0.5">Suporta múltiplos arquivos · PDF, Word, TXT, Markdown (MD), Planilhas e Imagens</p>
            </div>

            <div className="mt-1 px-3 py-1 rounded bg-card border border-border text-[9px] font-black uppercase text-primary">
              {uploadMode === "embeddings" ? "Modo Ativo: Embedding de IA" : "Modo Ativo: Formato Real de Envio + RAG"}
            </div>
          </div>
        ) : (
          <div className="border border-border/80 bg-muted/20 rounded-2xl p-8 text-center text-xs text-muted-foreground select-none shrink-0 mb-4">
            Selecione uma pasta na árvore de diretórios ao lado para habilitar uploads.
          </div>
        )}

        {/* Painel de Fila de Upload */}
        {uploadQueue.length > 0 && (
          <div className="mt-3 rounded-xl border border-border bg-card overflow-hidden shrink-0">
            <div className="flex items-center justify-between px-3 py-2 bg-muted/40 border-b border-border">
              <div className="flex items-center gap-1.5 text-[10px] font-black text-foreground uppercase">
                <ListChecks className="h-3.5 w-3.5 text-primary" />
                <span>Fila de Upload</span>
                <span className="text-muted-foreground font-normal">
                  ({uploadQueue.filter(i => i.status === "done").length}/{uploadQueue.length} concluídos)
                </span>
              </div>
              {!isQueueRunning && (
                <button
                  onClick={clearQueue}
                  className="text-[9px] text-muted-foreground hover:text-foreground transition px-2 py-0.5 rounded hover:bg-muted cursor-pointer"
                >
                  Limpar
                </button>
              )}
            </div>
            <div className="max-h-40 overflow-y-auto scrollbar-thin divide-y divide-border/50">
              {uploadQueue.map((item, idx) => (
                <div key={idx} className="flex items-center gap-2 px-3 py-1.5">
                  {item.status === "done" && <Check className="h-3.5 w-3.5 text-emerald-500 shrink-0" />}
                  {item.status === "error" && <X className="h-3.5 w-3.5 text-red-500 shrink-0" />}
                  {item.status === "uploading" && <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />}
                  {item.status === "pending" && <div className="h-3.5 w-3.5 rounded-full border-2 border-muted-foreground/30 shrink-0" />}
                  <div className="flex-1 min-w-0">
                    <p className="text-[10px] text-foreground truncate font-medium">{item.file.name}</p>
                    {item.status === "uploading" && (
                      <div className="w-full bg-border rounded-full h-0.5 mt-0.5 overflow-hidden">
                        <div className="bg-primary h-full rounded-full transition-all duration-300 animate-pulse" style={{ width: "60%" }} />
                      </div>
                    )}
                    {item.status === "error" && (
                      <p className="text-[9px] text-red-500 truncate">{item.error}</p>
                    )}
                  </div>
                  <span className={`text-[9px] shrink-0 font-bold ${
                    item.status === "done" ? "text-emerald-500" :
                    item.status === "error" ? "text-red-500" :
                    item.status === "uploading" ? "text-primary animate-pulse" :
                    "text-muted-foreground"
                  }`}>
                    {item.status === "done" ? "OK" :
                     item.status === "error" ? "ERRO" :
                     item.status === "uploading" ? "↑" : "..."}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Lista de Arquivos (Paginada para performance instantânea) */}
        <div className="flex-1 overflow-y-auto mt-4 scrollbar-thin min-h-0 pr-1 select-none">
          {selectedFolderId ? (
            filteredFolderFiles.length === 0 ? (
              <div className="text-center text-muted-foreground/60 text-xs py-16">
                {folderFileSearch.trim()
                  ? `Nenhum arquivo encontrado para "${folderFileSearch}".`
                  : "Pasta vazia. Suba arquivos acima ou mova itens para cá!"}
              </div>
            ) : (
              <div className="space-y-2 pb-2">
                {visibleFolderFiles.map((file) => (
                  <div
                    draggable
                    onDragStart={(e) => handleFileDragStart(e, file.id)}
                    key={file.id}
                    className="group flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-border bg-card hover:bg-muted/30 transition shadow-soft"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      {getFileIcon(file.type)}
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-foreground truncate max-w-sm">{file.name}</p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">
                          {file.size} · Enviado em {file.uploadedAt}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {/* Seletor customizado (Popover) para mover arquivo entre pastas sem exigir drag-and-drop */}
                      {folders.length > 1 && (
                        <MoveFileToFolderPopover
                          file={file}
                          folders={folders}
                          onMove={handleMoveFileToFolder}
                        />
                      )}

                      {/* Botão de Ver Conteúdo Extraído (RAG Inspector) — disponível para Embeddings e Documentos em Formato Real */}
                      {!(file.format === "real" && file.type === "image") && (
                        <SystemTooltip content="Ver o texto que a IA aprendeu deste arquivo">
                          <button
                            type="button"
                            disabled={loadingContentId === file.id}
                            onClick={async () => {
                              const content = await fetchFileContent(file.id);
                              setPreviewFile({ ...file, content } as any);
                            }}
                            className="flex items-center gap-1 px-2.5 py-1 min-h-9 md:min-h-0 rounded-lg bg-card border border-border hover:border-primary/40 hover:bg-primary-soft/40 text-[10px] font-bold text-foreground hover:text-primary transition cursor-pointer shadow-soft disabled:opacity-50"
                          >
                            {loadingContentId === file.id
                              ? <Loader2 className="h-3 w-3 animate-spin text-primary" />
                              : <Eye className="h-3 w-3 text-primary" />
                            }
                            <span>Ver RAG</span>
                          </button>
                        </SystemTooltip>
                      )}

                      {/* Botão Ver Foto — apenas para Formato Real + imagem (abre instantaneamente via stream binário) */}
                      {file.format === "real" && file.type === "image" && (
                        <SystemTooltip content={`Visualizar a imagem real que ${persona.name} envia`}>
                          <button
                            type="button"
                            onClick={() => {
                              setPreviewImageFile(file as any);
                            }}
                            className="flex items-center gap-1 px-2.5 py-1 min-h-9 md:min-h-0 rounded-lg bg-card border border-border hover:border-amber-400/60 hover:bg-amber-50/40 dark:hover:bg-amber-900/20 text-[10px] font-bold text-foreground hover:text-amber-600 transition cursor-pointer shadow-soft"
                          >
                            <ImageIcon className="h-3 w-3 text-amber-500" />
                            <span>Ver Foto</span>
                          </button>
                        </SystemTooltip>
                      )}

                      {/* Badge do Formato */}
                      {file.format === "embeddings" ? (
                        <SystemTooltip content="Armazenado no cérebro da IA para aprendizado RAG">
                          <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-primary-soft text-primary border border-primary/25 select-none">
                            <Brain className="h-2.5 w-2.5" />
                            <span>Embedding</span>
                          </span>
                        </SystemTooltip>
                      ) : (
                        <SystemTooltip content="Arquivo real disponível para envio direto (Catálogo, Chat e Triagem)">
                          <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-primary-soft/60 text-primary/80 border border-primary/20 select-none">
                            <Paperclip className="h-2.5 w-2.5" />
                            <span>Real</span>
                          </span>
                        </SystemTooltip>
                      )}

                      <SystemTooltip content="Remover arquivo">
                        <button
                          type="button"
                          aria-label={`Remover arquivo ${file.name}`}
                          onClick={() => handleDeleteFile(file.id)}
                          className="opacity-100 md:opacity-0 md:group-hover:opacity-100 h-9 w-9 md:h-7 md:w-7 inline-flex items-center justify-center rounded-lg hover:bg-muted hover:text-red-500 text-muted-foreground transition cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </SystemTooltip>
                    </div>
                  </div>
                ))}

                {filteredFolderFiles.length > visibleFilesLimit && (
                  <div className="pt-2 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setVisibleFilesLimit((prev) => prev + FILES_BATCH_SIZE)}
                      className="min-h-10 px-4 py-2 rounded-xl border border-border bg-muted/40 hover:bg-muted text-xs font-bold text-foreground transition cursor-pointer"
                    >
                      Mostrar mais arquivos (+{filteredFolderFiles.length - visibleFilesLimit})
                    </button>
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="text-center text-muted-foreground/60 text-xs py-16">
              Selecione um diretório para navegar nos arquivos.
            </div>
          )}
        </div>
      </div>

      {/* ── MODAL: Visualizador de Conteúdo Extraído (RAG Inspector) ─────────── */}
      {previewFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="bg-card border border-border rounded-2xl w-full max-w-2xl max-h-[85vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">
            {/* Header */}
            <div className="flex items-center justify-between p-4 border-b border-border bg-muted/20">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-primary-soft text-primary flex items-center justify-center flex-shrink-0 border border-primary/20">
                  <BookOpen className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-extrabold text-foreground truncate">{previewFile.name}</h3>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[9px] font-black uppercase bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                      <Sparkles className="w-2.5 h-2.5" /> Ativo no Cérebro da IA
                    </span>
                  </div>
                  <p className="text-[10px] text-muted-foreground">
                    {previewFile.size} · Extração de Texto para Gemini & Telefonia
                  </p>
                </div>
              </div>

              <button
                onClick={() => setPreviewFile(null)}
                className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Conteúdo de Texto Extraído */}
            <div className="p-4 flex-1 overflow-y-auto min-h-0 bg-background/50 font-mono text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap select-text scrollbar-thin">
              {previewFile.content && previewFile.content.trim().length > 0 ? (
                previewFile.content
              ) : (
                <div className="flex flex-col items-center justify-center py-12 text-muted-foreground text-xs gap-2">
                  <FileText className="w-8 h-8 opacity-30" />
                  <span>Nenhum texto bruto disponível para este arquivo.</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-3.5 border-t border-border bg-muted/20 flex items-center justify-between text-[11px] text-muted-foreground">
              <span>
                Total de caracteres: <strong className="text-foreground">{previewFile.content ? previewFile.content.length.toLocaleString("pt-BR") : 0}</strong>
              </span>
              <button
                onClick={() => setPreviewFile(null)}
                className="px-4 py-1.5 bg-primary text-primary-foreground font-bold rounded-xl text-xs hover:opacity-90 transition cursor-pointer shadow-soft"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL: Preview de Imagem Real (Ver Foto) ──────────────────────────── */}
      {previewImageFile && (() => {
        const content = previewImageFile.content || "";
        const base64Start = content.indexOf("[BASE64:");
        let base64Data: string | null = null;
        if (base64Start !== -1) {
          const base64End = content.indexOf("]", base64Start + 8);
          base64Data = base64End !== -1 ? content.slice(base64Start + 8, base64End) : content.slice(base64Start + 8);
        }
        const ext = previewImageFile.name.split(".").pop()?.toLowerCase() || "jpeg";
        const mimeMap: Record<string, string> = { jpg: "jpeg", jpeg: "jpeg", png: "png", webp: "webp", gif: "gif" };
        const mime = `image/${mimeMap[ext] || "jpeg"}`;
        const imgSrc = base64Data
          ? `data:${mime};base64,${base64Data}`
          : `${BACKEND_URL}/api/valentina/catalog-images?action=rawImage&fileId=${encodeURIComponent(previewImageFile.id)}`;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-in fade-in duration-200">
            <div className="bg-card border border-border rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">
              {/* Header */}
              <div className="flex items-center justify-between p-4 border-b border-border bg-muted/20">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-amber-500/10 text-amber-600 flex items-center justify-center flex-shrink-0 border border-amber-500/20">
                    <ImageIcon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-extrabold text-foreground truncate">{previewImageFile.name}</h3>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[9px] font-black uppercase bg-amber-500/10 text-amber-600 border border-amber-500/30">
                        <Paperclip className="w-2.5 h-2.5" /> Formato Real
                      </span>
                    </div>
                    <p className="text-[10px] text-muted-foreground">
                      {previewImageFile.size} · Imagem enviada diretamente por {persona.name}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setPreviewImageFile(null)}
                  className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Imagem */}
              <div className="flex-1 overflow-auto flex items-center justify-center p-4 bg-background/60 min-h-0">
                {imgSrc ? (
                  <img
                    src={imgSrc}
                    alt={previewImageFile.name}
                    className="max-w-full max-h-[60vh] object-contain rounded-xl shadow-md"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center py-16 text-muted-foreground gap-3">
                    <ImageIcon className="w-12 h-12 opacity-20" />
                    <span className="text-xs">Imagem não disponível — base64 não encontrado no banco.</span>
                    <span className="text-[10px] text-muted-foreground/60">
                      Tente re-subir o arquivo em Formato Real.
                    </span>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="p-3.5 border-t border-border bg-muted/20 flex items-center justify-end">
                <button
                  onClick={() => setPreviewImageFile(null)}
                  className="px-4 py-1.5 bg-primary text-primary-foreground font-bold rounded-xl text-xs hover:opacity-90 transition cursor-pointer shadow-soft"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        );
      })()}

    </div>
  );
}
