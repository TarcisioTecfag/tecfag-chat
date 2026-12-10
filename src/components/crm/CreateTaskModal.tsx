import React, { useState, useEffect, useRef } from "react";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SystemTooltip } from "@/components/ui/tooltip";
import {
  X,
  Calendar as CalendarIcon,
  Clock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Phone,
  Mail,
  Users,
  CheckSquare,
  Utensils,
  MapPin,
  Search,
  Loader2,
  Lock,
} from "lucide-react";
import { toast } from "sonner";
import { useTrainingSurface } from "@/hooks/useTrainingSurface";
import {
  formatBrDateFromDate,
  maskBrDateInput,
  maskTimeInput,
  parseBrDateInput,
  parseTimeInput,
} from "@/lib/date-time-input";

// Ícone SVG do WhatsApp
function WhatsAppIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91C2.13 13.66 2.59 15.36 3.45 16.86L2.05 22L7.3 20.62C8.75 21.41 10.38 21.83 12.04 21.83C17.5 21.83 21.95 17.38 21.95 11.92C21.95 9.27 20.92 6.78 19.05 4.91C17.18 3.03 14.69 2 12.04 2ZM12.05 20.15C10.57 20.15 9.12 19.76 7.85 19.01L7.55 18.83L4.43 19.65L5.26 16.61L5.06 16.29C4.24 14.99 3.81 13.47 3.81 11.91C3.81 7.37 7.5 3.68 12.05 3.68C14.25 3.68 16.31 4.54 17.87 6.1C19.42 7.66 20.28 9.72 20.28 11.92C20.28 16.46 16.59 20.15 12.05 20.15ZM16.56 14.33C16.31 14.21 15.09 13.61 14.86 13.52C14.63 13.44 14.47 13.4 14.31 13.64C14.15 13.88 13.68 14.43 13.54 14.59C13.4 14.75 13.26 14.77 13.01 14.65C12.76 14.53 11.96 14.27 11.02 13.43C10.28 12.77 9.78 11.96 9.64 11.72C9.5 11.48 9.62 11.35 9.75 11.23C9.86 11.12 10 10.95 10.12 10.81C10.24 10.67 10.28 10.57 10.36 10.41C10.44 10.25 10.4 10.11 10.34 9.99C10.28 9.87 9.8 8.68 9.6 8.19C9.4 7.71 9.2 7.77 9.05 7.76H8.58C8.42 7.76 8.16 7.82 7.94 8.06C7.72 8.3 7.1 8.88 7.1 10.06C7.1 11.24 7.96 12.38 8.08 12.54C8.2 12.7 9.77 15.12 12.18 16.16C12.75 16.41 13.2 16.56 13.54 16.67C14.12 16.85 14.65 16.82 15.07 16.76C15.54 16.69 16.51 16.17 16.71 15.6C16.91 15.03 16.91 14.54 16.85 14.44C16.79 14.34 16.63 14.28 16.56 14.33Z" />
    </svg>
  );
}

export type CrmTaskType = "call" | "email" | "meeting" | "task" | "lunch" | "visit" | "whatsapp";

export const CRM_TASK_TYPES: Array<{
  id: CrmTaskType;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "call", label: "Ligar", icon: Phone },
  { id: "email", label: "Email", icon: Mail },
  { id: "meeting", label: "Reunião", icon: Users },
  { id: "task", label: "Tarefa", icon: CheckSquare },
  { id: "lunch", label: "Almoço", icon: Utensils },
  { id: "visit", label: "Visita", icon: MapPin },
  { id: "whatsapp", label: "WhatsApp", icon: WhatsAppIcon },
];

const MONTH_NAMES_PT = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

const WEEKDAY_NAMES_PT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sab"];

const HOURS_LIST = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES_LIST = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));

interface DealOption {
  id: string;
  title: string;
  accountId?: string | null;
  account?: { id: string; name: string } | null;
}

export interface EditingTaskData {
  id: string;
  dealId: string | null;
  dealTitle?: string | null;
  dealName?: string | null;
  accountName?: string | null;
  name?: string;
  title?: string;
  description?: string | null;
  type: string;
  dueDate?: string | null;
  contactId?: string | null;
  contactName?: string | null;
  conversationId?: string | null;
  assignedOperatorId?: string | null;
  assignedOperatorIds?: string[] | null;
}

export interface CreateTaskModalProps {
  isOpen?: boolean;
  open?: boolean;
  onClose: () => void;
  onTaskCreated?: (task?: any) => void;
  onCreated?: (task?: any) => void;
  dealId?: string | null;
  dealTitle?: string | null;
  accountId?: string | null;
  accountName?: string | null;
  operators?: Array<{ id: string; name: string }>;
  currentOperatorId?: string | null;
  defaultDate?: Date | null;
  editingTask?: EditingTaskData | null;
}

export function CreateTaskModal({
  isOpen: isOpenProp,
  open: openProp,
  onClose,
  onTaskCreated,
  onCreated,
  dealId: initialDealId,
  dealTitle: initialDealTitle,
  accountId: initialAccountId,
  accountName: initialAccountName,
  operators: initialOperatorsProp,
  currentOperatorId,
  defaultDate,
  editingTask,
}: CreateTaskModalProps) {
  const isOpen = Boolean(isOpenProp ?? openProp);
  const handleTaskCreated = onTaskCreated ?? onCreated;
  const [fallbackOperators, setFallbackOperators] = useState<Array<{ id: string; name: string }>>([]);
  const initialOperators = React.useMemo(() => {
    if (Array.isArray(initialOperatorsProp) && initialOperatorsProp.length > 0) {
      return initialOperatorsProp;
    }
    return fallbackOperators;
  }, [initialOperatorsProp, fallbackOperators]);
  const isEditMode = Boolean(editingTask);

  useEffect(() => {
    if (!isOpen) return;
    if (Array.isArray(initialOperatorsProp) && initialOperatorsProp.length > 0) return;
    if (fallbackOperators.length > 0) return;
    let mounted = true;
    fetch("/api/operators?lite=true")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!mounted || !data) return;
        const list = Array.isArray(data) ? data : Array.isArray(data.operators) ? data.operators : [];
        setFallbackOperators(
          list
            .filter((op: any) => op && op.id && op.name)
            .map((op: any) => ({ id: String(op.id), name: String(op.name) }))
        );
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [isOpen, initialOperatorsProp, fallbackOperators.length]);

  // Negociação selecionada
  const [selectedDealId, setSelectedDealId] = useState<string | null>(editingTask?.dealId || initialDealId || null);
  const [selectedDealTitle, setSelectedDealTitle] = useState<string>(editingTask?.dealTitle || editingTask?.dealName || initialDealTitle || "");
  const [selectedAccountName, setSelectedAccountName] = useState<string>(editingTask?.accountName || editingTask?.contactName || initialAccountName || "");

  // Campos do formulário
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [selectedOperatorIds, setSelectedOperatorIds] = useState<string[]>([]);
  const [taskType, setTaskType] = useState<CrmTaskType>("task");
  const [scheduledDate, setScheduledDate] = useState<Date>(new Date());
  const [dateInput, setDateInput] = useState<string>(() => formatBrDateFromDate(new Date()));
  const [isDateInvalid, setIsDateInvalid] = useState(false);
  const [scheduledTime, setScheduledTime] = useState("10:00");
  const [timeInput, setTimeInput] = useState("10:00");
  const [isTimeInvalid, setIsTimeInvalid] = useState(false);
  const [markAsCompleted, setMarkAsCompleted] = useState(false);

  // Estados de controle de popovers
  const [isDealOpen, setIsDealOpen] = useState(false);
  const [isOperatorOpen, setIsOperatorOpen] = useState(false);
  const [isTypeOpen, setIsTypeOpen] = useState(false);
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [isTimeOpen, setIsTimeOpen] = useState(false);

  const dateAnchorRef = useRef<HTMLDivElement>(null);
  const timeAnchorRef = useRef<HTMLDivElement>(null);
  const initializedSessionKeyRef = useRef<string | null>(null);
  const userTouchedOperatorsRef = useRef<boolean>(false);

  // Busca de Deals (quando não travado)
  const [dealQuery, setDealQuery] = useState("");
  const [dealOptions, setDealOptions] = useState<DealOption[]>([]);
  const [loadingDeals, setLoadingDeals] = useState(false);

  const [operatorSearch, setOperatorSearch] = useState("");
  const [saving, setSaving] = useState(false);

  // Calendário customizado: mês e ano em exibição
  const [calendarMonth, setCalendarMonth] = useState<number>(new Date().getMonth());
  const [calendarYear, setCalendarYear] = useState<number>(new Date().getFullYear());

  // Trava o campo de negociação quando o modal foi aberto a partir de uma negociação específica ou em modo edição
  const isDealLocked = Boolean(initialDealId || editingTask?.dealId);

  // Chave estável da sessão do drawer: garante que re-renders externos (SSE, polling de 12s, arrays inline de operators)
  // JAMAIS resetem Assunto, Descrição, Data ou Horário enquanto o usuário estiver preenchendo ou editando a tarefa.
  const sessionKey = isOpen
    ? editingTask
      ? `edit:${editingTask.id}`
      : `create:${initialDealId || "free"}`
    : null;

  // Reset e inicialização estritamente na abertura do drawer (ou troca real da tarefa/negociação alvo)
  useEffect(() => {
    if (!isOpen || !sessionKey) {
      initializedSessionKeyRef.current = null;
      userTouchedOperatorsRef.current = false;
      setIsDealOpen(false);
      setIsOperatorOpen(false);
      setIsTypeOpen(false);
      setIsCalendarOpen(false);
      setIsTimeOpen(false);
      return;
    }

    if (initializedSessionKeyRef.current === sessionKey) {
      return;
    }

    initializedSessionKeyRef.current = sessionKey;
    userTouchedOperatorsRef.current = false;

    if (editingTask) {
      setSelectedDealId(editingTask.dealId || null);
      setSelectedDealTitle(editingTask.dealTitle || editingTask.dealName || initialDealTitle || "");
      setSelectedAccountName(editingTask.accountName || editingTask.contactName || initialAccountName || "");
      setSubject(editingTask.name || editingTask.title || "");
      setDescription(editingTask.description || "");
      const validType = CRM_TASK_TYPES.some((t) => t.id === editingTask.type)
        ? (editingTask.type as CrmTaskType)
        : "task";
      setTaskType(validType);
      setMarkAsCompleted(false);

      const baseDate = editingTask.dueDate ? new Date(editingTask.dueDate) : new Date();
      const validDate = Number.isNaN(baseDate.getTime()) ? new Date() : baseDate;
      setScheduledDate(validDate);
      setDateInput(formatBrDateFromDate(validDate));
      setIsDateInvalid(false);
      setCalendarMonth(validDate.getMonth());
      setCalendarYear(validDate.getFullYear());

      const hours = String(validDate.getHours()).padStart(2, "0");
      const minutes = String(validDate.getMinutes()).padStart(2, "0");
      const formattedTime = `${hours}:${minutes}`;
      setScheduledTime(formattedTime);
      setTimeInput(formattedTime);
      setIsTimeInvalid(false);

      if (Array.isArray(editingTask.assignedOperatorIds) && editingTask.assignedOperatorIds.length > 0) {
        setSelectedOperatorIds(editingTask.assignedOperatorIds.filter(Boolean));
      } else if (editingTask.assignedOperatorId) {
        setSelectedOperatorIds([editingTask.assignedOperatorId]);
      } else if (currentOperatorId) {
        setSelectedOperatorIds([currentOperatorId]);
      } else if (initialOperators.length > 0) {
        setSelectedOperatorIds([initialOperators[0].id]);
      } else {
        setSelectedOperatorIds([]);
      }
      setDealQuery("");
      setOperatorSearch("");
      return;
    }

    setSelectedDealId(initialDealId || null);
    setSelectedDealTitle(initialDealTitle || "");
    setSelectedAccountName(initialAccountName || "");

    setSubject("");
    setDescription("");
    setTaskType("task");
    setMarkAsCompleted(false);

    // Inicializa data a partir de defaultDate (dia clicado no calendário) ou data atual
    const now = new Date();
    const baseDate = defaultDate && !Number.isNaN(defaultDate.getTime()) ? new Date(defaultDate) : now;
    setScheduledDate(baseDate);
    setDateInput(formatBrDateFromDate(baseDate));
    setIsDateInvalid(false);
    setCalendarMonth(baseDate.getMonth());
    setCalendarYear(baseDate.getFullYear());

    // Hora atual formatada HH:mm
    const hours = String(now.getHours()).padStart(2, "0");
    const minutes = String(now.getMinutes()).padStart(2, "0");
    const formattedTime = `${hours}:${minutes}`;
    setScheduledTime(formattedTime);
    setTimeInput(formattedTime);
    setIsTimeInvalid(false);

    // Responsável padrão
    if (currentOperatorId) {
      setSelectedOperatorIds([currentOperatorId]);
    } else if (initialOperators.length > 0) {
      setSelectedOperatorIds([initialOperators[0].id]);
    } else {
      setSelectedOperatorIds([]);
    }

    setDealQuery("");
    setOperatorSearch("");
  }, [isOpen, sessionKey, editingTask, initialDealId, initialDealTitle, initialAccountName, currentOperatorId, initialOperators, defaultDate]);

  // Se os operadores carregarem assincronamente após abrir o modal e nenhum responsável tiver sido definido ainda,
  // preenche apenas o responsável padrão sem jamais tocar em Assunto, Descrição, Data ou Horário.
  useEffect(() => {
    if (!isOpen || editingTask || userTouchedOperatorsRef.current) return;
    if (selectedOperatorIds.length > 0) return;
    if (currentOperatorId) {
      setSelectedOperatorIds([currentOperatorId]);
    } else if (initialOperators.length > 0) {
      setSelectedOperatorIds([initialOperators[0].id]);
    }
  }, [isOpen, editingTask, currentOperatorId, initialOperators, selectedOperatorIds.length]);

  // Se tem initialDealId, busca dados da negociação para exibir subtítulo e alocar o dono do lead como responsável padrão
  useEffect(() => {
    if (!isOpen || !initialDealId) return;
    if (initialAccountName && (currentOperatorId || editingTask)) return;
    let isMounted = true;
    fetch(`/api/crm/deals/${initialDealId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!isMounted || !data?.deal) return;
        if (data.deal.account?.name) {
          setSelectedAccountName(data.deal.account.name);
        }
        if (!selectedDealTitle && data.deal.title) {
          setSelectedDealTitle(data.deal.title);
        }
        const dealOwnerId = data.deal.operatorId || data.deal.ownerId;
        if (!editingTask && dealOwnerId && !currentOperatorId && !userTouchedOperatorsRef.current) {
          setSelectedOperatorIds([dealOwnerId]);
        }
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [isOpen, initialDealId, initialAccountName, currentOperatorId, editingTask, selectedDealTitle]);

  // Busca de negociações quando destravado
  useEffect(() => {
    if (!isOpen || isDealLocked) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoadingDeals(true);
      try {
        const params = new URLSearchParams({ limit: "30", status: "open" });
        if (dealQuery.trim()) params.set("search", dealQuery.trim());
        const res = await fetch(`/api/crm/deals?${params}`, { signal: controller.signal });
        if (res.ok) {
          const data = await res.json();
          setDealOptions(data.deals || []);
        }
      } catch (err: any) {
        if (!controller.signal.aborted) {
          console.error("Erro ao buscar negociações:", err);
        }
      } finally {
        if (!controller.signal.aborted) setLoadingDeals(false);
      }
    }, 250);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [isOpen, dealQuery, isDealLocked]);

  const handleSelectDeal = (deal: DealOption) => {
    setSelectedDealId(deal.id);
    setSelectedDealTitle(deal.title);
    setSelectedAccountName(deal.account?.name || "");
    const dealOwnerId = (deal as any).operatorId || (deal as any).ownerId;
    if (!editingTask && dealOwnerId) {
      setSelectedOperatorIds([dealOwnerId]);
    }
    setIsDealOpen(false);
  };

  useTrainingSurface("tasks.create-modal", (step) => {
    if (!isOpen) return false;
    setIsDealOpen(step.id === "tasks.new-context");
    return true;
  });

  // Toggle responsável (multi-seleção com checkboxes)
  const toggleOperator = (opId: string) => {
    userTouchedOperatorsRef.current = true;
    setSelectedOperatorIds((prev) =>
      prev.includes(opId) ? prev.filter((id) => id !== opId) : [...prev, opId]
    );
  };

  const removeOperator = (opId: string) => {
    userTouchedOperatorsRef.current = true;
    setSelectedOperatorIds((prev) => prev.filter((id) => id !== opId));
  };

  const clearAllOperators = () => {
    userTouchedOperatorsRef.current = true;
    setSelectedOperatorIds([]);
  };

  // Operadores selecionados para exibir como badges
  const selectedOperators = initialOperators.filter((op) => selectedOperatorIds.includes(op.id));

  // Operadores filtrados pela busca
  const filteredOperators = initialOperators.filter((op) =>
    op.name.toLowerCase().includes(operatorSearch.toLowerCase())
  );

  // Tipo de tarefa ativo
  const currentTaskTypeObj = CRM_TASK_TYPES.find((t) => t.id === taskType) || CRM_TASK_TYPES[3];
  const CurrentTaskIcon = currentTaskTypeObj.icon;

  // Horário decomposto para o seletor visual
  const [currentHour, currentMin] = (scheduledTime || "10:00").split(":");
  const selectedHour = currentHour || "10";
  const selectedMin = currentMin || "00";

  // Handlers de digitação via teclado para Data (DD/MM/AAAA) e Horário (HH:mm)
  const handleDateInputChange = (raw: string) => {
    const masked = maskBrDateInput(raw, dateInput);
    setDateInput(masked);
    const parsed = parseBrDateInput(masked, { allowTwoDigitYear: false });
    if (parsed) {
      setScheduledDate(parsed);
      setCalendarMonth(parsed.getMonth());
      setCalendarYear(parsed.getFullYear());
      setIsDateInvalid(false);
    } else {
      setIsDateInvalid(masked.length === 10);
    }
  };

  const handleDateInputBlur = () => {
    if (!dateInput.trim()) {
      setDateInput(formatBrDateFromDate(scheduledDate));
      setIsDateInvalid(false);
      return;
    }
    const parsed = parseBrDateInput(dateInput, { allowTwoDigitYear: true });
    if (parsed) {
      setScheduledDate(parsed);
      setCalendarMonth(parsed.getMonth());
      setCalendarYear(parsed.getFullYear());
      setDateInput(formatBrDateFromDate(parsed));
      setIsDateInvalid(false);
    } else {
      setIsDateInvalid(true);
    }
  };

  const handleTimeInputChange = (raw: string) => {
    const masked = maskTimeInput(raw, timeInput);
    setTimeInput(masked);
    const parsed = parseTimeInput(masked, { allowShorthand: false });
    if (parsed) {
      setScheduledTime(parsed);
      setIsTimeInvalid(false);
    } else {
      setIsTimeInvalid(masked.length === 5);
    }
  };

  const handleTimeInputBlur = () => {
    if (!timeInput.trim()) {
      setTimeInput(scheduledTime || "10:00");
      setIsTimeInvalid(false);
      return;
    }
    const parsed = parseTimeInput(timeInput, { allowShorthand: true });
    if (parsed) {
      setScheduledTime(parsed);
      setTimeInput(parsed);
      setIsTimeInvalid(false);
    } else {
      setIsTimeInvalid(true);
    }
  };

  // Funções do calendário customizado
  const prevMonth = () => {
    if (calendarMonth === 0) {
      setCalendarMonth(11);
      setCalendarYear((y) => y - 1);
    } else {
      setCalendarMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (calendarMonth === 11) {
      setCalendarMonth(0);
      setCalendarYear((y) => y + 1);
    } else {
      setCalendarMonth((m) => m + 1);
    }
  };

  const handleSelectDay = (day: number, monthOffset: number = 0) => {
    let targetMonth = calendarMonth + monthOffset;
    let targetYear = calendarYear;

    if (targetMonth < 0) {
      targetMonth = 11;
      targetYear -= 1;
    } else if (targetMonth > 11) {
      targetMonth = 0;
      targetYear += 1;
    }

    const newDate = new Date(targetYear, targetMonth, day);
    setScheduledDate(newDate);
    setCalendarMonth(newDate.getMonth());
    setCalendarYear(newDate.getFullYear());
    setDateInput(formatBrDateFromDate(newDate));
    setIsDateInvalid(false);
    setIsCalendarOpen(false);
  };

  const handleQuickDateOffset = (daysOffset: number) => {
    const target = new Date();
    target.setHours(0, 0, 0, 0);
    target.setDate(target.getDate() + daysOffset);
    setScheduledDate(target);
    setCalendarMonth(target.getMonth());
    setCalendarYear(target.getFullYear());
    setDateInput(formatBrDateFromDate(target));
    setIsDateInvalid(false);
    setIsCalendarOpen(false);
  };

  // Matriz de dias para renderizar o calendário idêntico ao padrão RD
  const renderCalendarDays = () => {
    const firstDayIndex = new Date(calendarYear, calendarMonth, 1).getDay(); // 0 = Domingo
    const daysInCurrentMonth = new Date(calendarYear, calendarMonth + 1, 0).getDate();
    const daysInPrevMonth = new Date(calendarYear, calendarMonth, 0).getDate();

    const cells: React.ReactNode[] = [];

    // Dias do mês anterior
    for (let i = firstDayIndex - 1; i >= 0; i--) {
      const dayNum = daysInPrevMonth - i;
      cells.push(
        <button
          key={`prev-${dayNum}`}
          type="button"
          onClick={() => handleSelectDay(dayNum, -1)}
          className="h-8 w-8 text-xs text-muted-foreground/45 hover:bg-muted/50 rounded-lg flex items-center justify-center transition-colors cursor-pointer"
        >
          {dayNum}
        </button>
      );
    }

    // Dias do mês atual
    for (let day = 1; day <= daysInCurrentMonth; day++) {
      const isSelected =
        scheduledDate.getDate() === day &&
        scheduledDate.getMonth() === calendarMonth &&
        scheduledDate.getFullYear() === calendarYear;

      cells.push(
        <button
          key={`cur-${day}`}
          type="button"
          onClick={() => handleSelectDay(day, 0)}
          className={`h-8 w-8 text-xs font-semibold rounded-lg flex items-center justify-center transition-all cursor-pointer ${
            isSelected
              ? "bg-primary text-primary-foreground font-bold shadow-xs hover:bg-primary/90"
              : "text-foreground hover:bg-muted"
          }`}
        >
          {day}
        </button>
      );
    }

    // Dias do próximo mês para completar grade
    const totalFilled = cells.length;
    const remaining = (7 - (totalFilled % 7)) % 7;
    for (let day = 1; day <= remaining; day++) {
      cells.push(
        <button
          key={`next-${day}`}
          type="button"
          onClick={() => handleSelectDay(day, 1)}
          className="h-8 w-8 text-xs text-muted-foreground/45 hover:bg-muted/50 rounded-lg flex items-center justify-center transition-colors cursor-pointer"
        >
          {day}
        </button>
      );
    }

    return cells;
  };

  // Submissão do formulário
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDealId && !isEditMode) {
      toast.error("Por favor, selecione uma Negociação.");
      return;
    }
    if (!subject.trim()) {
      toast.error("Por favor, preencha o assunto da tarefa.");
      return;
    }

    const validatedDate = parseBrDateInput(dateInput, { allowTwoDigitYear: true });
    if (!validatedDate) {
      setIsDateInvalid(true);
      toast.error("Data inválida. Digite no formato DD/MM/AAAA ou selecione no calendário.");
      return;
    }

    const validatedTime = parseTimeInput(timeInput, { allowShorthand: true });
    if (!validatedTime) {
      setIsTimeInvalid(true);
      toast.error("Horário inválido. Informe um horário entre 00:00 e 23:59.");
      return;
    }

    setScheduledDate(validatedDate);
    setDateInput(formatBrDateFromDate(validatedDate));
    setIsDateInvalid(false);
    setScheduledTime(validatedTime);
    setTimeInput(validatedTime);
    setIsTimeInvalid(false);

    setSaving(true);
    try {
      // Monta data e hora
      const [hoursStr, minsStr] = validatedTime.split(":");
      const hours = parseInt(hoursStr || "10", 10);
      const minutes = parseInt(minsStr || "0", 10);

      const dueDateTime = new Date(
        validatedDate.getFullYear(),
        validatedDate.getMonth(),
        validatedDate.getDate(),
        hours,
        minutes
      );

      const targetOperators =
        selectedOperatorIds.length > 0
          ? selectedOperatorIds.filter(Boolean)
          : currentOperatorId
          ? [currentOperatorId]
          : [];

      if (editingTask) {
        const res = await fetch("/api/tasks", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            taskId: editingTask.id,
            type: taskType,
            title: subject.trim(),
            description: description.trim() || null,
            dueDate: dueDateTime.toISOString(),
            assignedToOperatorId: targetOperators[0] || currentOperatorId || null,
            assignedToOperatorIds: targetOperators,
          }),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || "Não foi possível atualizar a tarefa.");
        }

        const data = await res.json();
        toast.success("Tarefa atualizada com sucesso!");
        handleTaskCreated?.(data.activity);
        onClose();
        return;
      }

      const payload = {
        type: taskType,
        title: subject.trim(),
        description: description.trim() || undefined,
        dueDate: dueDateTime.toISOString(),
        assignedToOperatorId: targetOperators[0] || undefined,
        assignedToOperatorIds: targetOperators,
        status: markAsCompleted ? "completed" : "pending",
        completed: markAsCompleted,
      };

      const res = await fetch(`/api/crm/deals/${selectedDealId}/activities`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Não foi possível criar a tarefa.");
      }

      const data = await res.json();
      const createdActivity = data.activity;

      toast.success(
        markAsCompleted
          ? "Tarefa criada e concluída!"
          : targetOperators.length > 1
            ? `Tarefa compartilhada agendada para ${targetOperators.length} responsáveis!`
            : "Tarefa agendada com sucesso!"
      );
      handleTaskCreated?.(createdActivity);
      onClose();
    } catch (err: any) {
      toast.error(err.message || (editingTask ? "Erro ao atualizar tarefa." : "Erro ao criar tarefa."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="z-[120] [&>button.absolute]:hidden flex h-full w-full max-w-[460px] flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-[460px] shadow-2xl border-l border-border"
      >
        {/* Cabeçalho do Drawer com botão fechar de 40x40px para toque mobile */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 border-b border-border/80 shrink-0">
          <SheetTitle className="text-base font-bold text-foreground">
            {isEditMode ? "Editar Tarefa" : "Criar Tarefa"}
          </SheetTitle>
          <SheetClose asChild>
            <button
              type="button"
              aria-label="Fechar"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </SheetClose>
        </div>

        <form data-tour="task-create.form" onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          {/* Corpo do Formulário com Scroll Suave */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 pb-8 space-y-4 text-xs scrollbar-thin">
            {/* 1. Negociação * */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">
                Negociação <span className="text-rose-500">*</span>
              </Label>
              {isDealLocked ? (
                <SystemTooltip content="A tarefa será criada exclusivamente para esta negociação.">
                  <div className="flex min-h-11 md:min-h-10 h-11 md:h-10 w-full items-center justify-between rounded-lg border border-border/80 bg-muted/40 px-3 py-2 text-xs text-muted-foreground cursor-not-allowed select-none">
                    <span className="truncate font-semibold text-foreground/80">
                      {selectedDealTitle || "Negociação atual"}
                      {selectedAccountName ? ` · ${selectedAccountName}` : ""}
                    </span>
                    <Lock className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0" />
                  </div>
                </SystemTooltip>
              ) : (
                <Popover open={isDealOpen} onOpenChange={setIsDealOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="flex min-h-11 md:min-h-10 h-11 md:h-10 w-full items-center justify-between rounded-lg border border-input bg-background px-3 py-2 text-xs transition-colors hover:bg-muted/40 cursor-pointer focus:outline-none focus:ring-1 focus:ring-primary"
                    >
                      <span className={selectedDealTitle ? "text-foreground font-semibold truncate" : "text-muted-foreground truncate"}>
                        {selectedDealTitle
                          ? `${selectedDealTitle}${selectedAccountName ? ` · ${selectedAccountName}` : ""}`
                          : "Selecionar negociação"}
                      </span>
                      <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0 opacity-70" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-[min(380px,calc(100vw-2rem))] p-2 z-[130]" align="start">
                    <div className="relative mb-2">
                      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                      <Input
                        value={dealQuery}
                        onChange={(e) => setDealQuery(e.target.value)}
                        placeholder="Buscar negociação..."
                        className="h-9 md:h-8 pl-8 text-xs"
                      />
                    </div>
                    <div className="max-h-48 overflow-y-auto space-y-1">
                      {loadingDeals ? (
                        <div className="flex items-center justify-center p-3 text-muted-foreground">
                          <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> Buscando...
                        </div>
                      ) : dealOptions.length > 0 ? (
                        dealOptions.map((deal) => (
                          <button
                            type="button"
                            key={deal.id}
                            onClick={() => handleSelectDeal(deal)}
                            className={`w-full min-h-10 md:min-h-0 text-left px-2.5 py-2 md:py-1.5 text-xs rounded-md transition-colors ${
                              deal.id === selectedDealId
                                ? "bg-primary/10 text-primary font-bold"
                                : "text-foreground hover:bg-muted"
                            }`}
                          >
                            <span className="block font-semibold">{deal.title}</span>
                            {deal.account?.name && (
                              <span className="block text-[11px] text-muted-foreground">
                                {deal.account.name}
                              </span>
                            )}
                          </button>
                        ))
                      ) : (
                        <p className="p-2 text-center text-muted-foreground text-xs">
                          Nenhuma negociação encontrada.
                        </p>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
            </div>

            {/* 3. Assunto da tarefa * */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">
                Assunto da tarefa <span className="text-rose-500">*</span>
              </Label>
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Assunto da tarefa"
                className="min-h-11 md:min-h-10 h-11 md:h-10 text-xs rounded-lg border-input"
                required
              />
            </div>

            {/* 4. Descrição da tarefa */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">
                Descrição da tarefa
              </Label>
              <Textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Descrição da tarefa"
                rows={3}
                className="text-xs rounded-lg border-input resize-y"
              />
            </div>

            {/* 5. Responsável * (Multi-seleção com tags & checkboxes) */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">
                Responsável <span className="text-rose-500">*</span>
              </Label>
              <Popover open={isOperatorOpen} onOpenChange={setIsOperatorOpen}>
                <PopoverTrigger asChild>
                  <div
                    className="min-h-11 md:min-h-[40px] w-full rounded-lg border border-input bg-background p-1.5 flex items-center justify-between cursor-pointer hover:border-border transition-colors focus-within:ring-1 focus-within:ring-primary"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
                      {selectedOperators.length > 0 ? (
                        selectedOperators.map((op) => (
                          <span
                            key={op.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-muted text-foreground text-xs font-medium"
                          >
                            <span>{op.name}</span>
                            <button
                              type="button"
                              aria-label={`Remover responsável ${op.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                removeOperator(op.id);
                              }}
                              className="inline-flex h-5 w-5 items-center justify-center rounded hover:text-rose-500 transition-colors cursor-pointer"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ))
                      ) : (
                        <span className="text-xs text-muted-foreground px-1.5">
                          Selecionar responsável
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0 ml-2">
                      {selectedOperators.length > 0 && (
                        <button
                          type="button"
                          aria-label="Limpar responsáveis"
                          onClick={(e) => {
                            e.stopPropagation();
                            clearAllOperators();
                          }}
                          className="inline-flex h-8 w-8 md:h-6 md:w-6 items-center justify-center rounded text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <ChevronDown className="h-4 w-4 text-muted-foreground opacity-70" />
                    </div>
                  </div>
                </PopoverTrigger>
                <PopoverContent className="w-[min(340px,calc(100vw-2rem))] p-2 z-[130]" align="start">
                  {initialOperators.length > 6 && (
                    <div className="relative mb-2">
                      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                      <Input
                        value={operatorSearch}
                        onChange={(e) => setOperatorSearch(e.target.value)}
                        placeholder="Buscar colaborador..."
                        className="h-9 md:h-8 pl-8 text-xs"
                      />
                    </div>
                  )}
                  <div className="max-h-56 overflow-y-auto space-y-1">
                    {filteredOperators.map((op) => {
                      const isChecked = selectedOperatorIds.includes(op.id);
                      return (
                        <div
                          key={op.id}
                          onClick={() => toggleOperator(op.id)}
                          className="flex min-h-10 md:min-h-0 items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-muted/80 cursor-pointer transition-colors"
                        >
                          <Checkbox
                            checked={isChecked}
                            onCheckedChange={() => toggleOperator(op.id)}
                            onClick={(e) => e.stopPropagation()}
                            className="data-[state=checked]:bg-primary data-[state=checked]:border-primary"
                          />
                          <span className="text-xs font-medium text-foreground">
                            {op.name}
                          </span>
                        </div>
                      );
                    })}
                    {filteredOperators.length === 0 && (
                      <p className="p-3 text-center text-xs text-muted-foreground">
                        Nenhum colaborador encontrado.
                      </p>
                    )}
                  </div>
                </PopoverContent>
              </Popover>
            </div>

            {/* 6. Tipo de tarefa * (Dropdown com Ícones na paleta padrão) */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">
                Tipo de tarefa <span className="text-rose-500">*</span>
              </Label>
              <Popover open={isTypeOpen} onOpenChange={setIsTypeOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="flex min-h-11 md:min-h-10 h-11 md:h-10 w-full items-center justify-between rounded-lg border border-input bg-background px-3 py-2 text-xs transition-colors hover:bg-muted/40 cursor-pointer focus:outline-none focus:ring-1 focus:ring-primary"
                  >
                    <div className="flex items-center gap-2">
                      <CurrentTaskIcon className="h-4 w-4 text-foreground/80 shrink-0" />
                      <span className="font-semibold text-foreground">{currentTaskTypeObj.label}</span>
                    </div>
                    <ChevronDown className="h-4 w-4 text-muted-foreground opacity-70" />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-[240px] p-1.5 rounded-xl shadow-lg border border-border z-[130]" align="start">
                  <div className="space-y-0.5">
                    {CRM_TASK_TYPES.map((t) => {
                      const Icon = t.icon;
                      const isSelected = t.id === taskType;
                      return (
                        <button
                          type="button"
                          key={t.id}
                          onClick={() => {
                            setTaskType(t.id);
                            setIsTypeOpen(false);
                          }}
                          className={`flex min-h-10 md:min-h-0 w-full items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                            isSelected
                              ? "bg-primary/10 text-primary font-bold"
                              : "text-foreground hover:bg-muted"
                          }`}
                        >
                          <Icon className={`h-4 w-4 shrink-0 ${isSelected ? "text-primary" : "text-foreground/75"}`} />
                          <span>{t.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </PopoverContent>
              </Popover>
            </div>

            {/* 7. Data do agendamento * (Digitável via teclado + Popover Calendário na paleta vermelha) */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">
                Data do agendamento <span className="text-rose-500">*</span>
              </Label>
              <Popover open={isCalendarOpen} onOpenChange={setIsCalendarOpen}>
                <PopoverAnchor asChild>
                  <div
                    ref={dateAnchorRef}
                    className={`relative flex min-h-11 md:min-h-10 h-11 md:h-10 w-full items-center rounded-lg border bg-background px-3 transition-colors ${
                      isDateInvalid
                        ? "border-rose-500 ring-1 ring-rose-500/30"
                        : "border-input hover:border-border focus-within:border-primary focus-within:ring-1 focus-within:ring-primary"
                    }`}
                  >
                    <SystemTooltip content="Abrir calendário">
                      <button
                        type="button"
                        onClick={() => setIsCalendarOpen((prev) => !prev)}
                        className="mr-1.5 -ml-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:text-primary transition-colors cursor-pointer shrink-0"
                        aria-label="Abrir calendário"
                      >
                        <CalendarIcon className="h-4 w-4" />
                      </button>
                    </SystemTooltip>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      value={dateInput}
                      placeholder="DD/MM/AAAA"
                      aria-label="Data do agendamento"
                      onFocus={() => setIsCalendarOpen(true)}
                      onClick={() => setIsCalendarOpen(true)}
                      onChange={(e) => handleDateInputChange(e.target.value)}
                      onBlur={handleDateInputBlur}
                      onKeyDown={(e) => {
                        if (e.key === "Escape" && isCalendarOpen) {
                          e.stopPropagation();
                          setIsCalendarOpen(false);
                        } else if (e.key === "Enter" && isCalendarOpen) {
                          e.preventDefault();
                          handleDateInputBlur();
                          setIsCalendarOpen(false);
                        } else if (e.key === "Tab") {
                          setIsCalendarOpen(false);
                        }
                      }}
                      className="w-full bg-transparent text-xs font-semibold text-foreground placeholder:text-muted-foreground focus:outline-none"
                    />
                    <SystemTooltip content={isCalendarOpen ? "Fechar calendário" : "Selecionar no calendário"}>
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => setIsCalendarOpen((prev) => !prev)}
                        className="ml-1 -mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                        aria-label="Alternar calendário"
                      >
                        <ChevronDown
                          className={`h-3.5 w-3.5 opacity-60 transition-transform ${
                            isCalendarOpen ? "rotate-180" : ""
                          }`}
                        />
                      </button>
                    </SystemTooltip>
                  </div>
                </PopoverAnchor>
                <PopoverContent
                  className="w-[280px] p-3 rounded-2xl border border-border shadow-xl bg-card z-[130]"
                  align="start"
                  onOpenAutoFocus={(e) => e.preventDefault()}
                  onCloseAutoFocus={(e) => e.preventDefault()}
                  onInteractOutside={(e) => {
                    if (dateAnchorRef.current?.contains(e.target as Node)) {
                      e.preventDefault();
                    }
                  }}
                >
                  {/* Header do Mês e Navegação */}
                  <div className="flex items-center justify-between mb-3 px-1">
                    <SystemTooltip content="Mês anterior">
                      <button
                        type="button"
                        aria-label="Mês anterior"
                        onClick={prevMonth}
                        className="h-9 w-9 md:h-7 md:w-7 flex items-center justify-center rounded-lg text-primary hover:bg-muted transition-colors cursor-pointer"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                    </SystemTooltip>
                    <span className="text-xs font-bold text-foreground">
                      {MONTH_NAMES_PT[calendarMonth]} {calendarYear}
                    </span>
                    <SystemTooltip content="Próximo mês">
                      <button
                        type="button"
                        aria-label="Próximo mês"
                        onClick={nextMonth}
                        className="h-9 w-9 md:h-7 md:w-7 flex items-center justify-center rounded-lg text-primary hover:bg-muted transition-colors cursor-pointer"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </SystemTooltip>
                  </div>

                  {/* Linha dos dias da semana */}
                  <div className="grid grid-cols-7 gap-1 mb-1 text-center">
                    {WEEKDAY_NAMES_PT.map((w) => (
                      <span key={w} className="text-[10px] font-bold text-muted-foreground">
                        {w}
                      </span>
                    ))}
                  </div>

                  {/* Grade dos dias do mês */}
                  <div className="grid grid-cols-7 gap-1 text-center">
                    {renderCalendarDays()}
                  </div>

                  {/* Atalhos rápidos */}
                  <div className="flex items-center justify-between pt-2 mt-2 border-t border-border/50 text-[10px]">
                    <button
                      type="button"
                      onClick={() => handleQuickDateOffset(0)}
                      className="font-semibold text-primary hover:underline cursor-pointer"
                    >
                      Hoje
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQuickDateOffset(1)}
                      className="font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      Amanhã
                    </button>
                  </div>
                </PopoverContent>
              </Popover>
              {isDateInvalid && (
                <p className="text-[11px] font-medium text-rose-500">
                  Informe uma data válida no formato DD/MM/AAAA.
                </p>
              )}
            </div>

            {/* 8. Horário da tarefa * (Digitável via teclado + Popover de Hora/Minuto) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-foreground">
                  Horário da tarefa <span className="text-rose-500">*</span>
                </Label>
              </div>
              <Popover open={isTimeOpen} onOpenChange={setIsTimeOpen}>
                <PopoverAnchor asChild>
                  <div
                    ref={timeAnchorRef}
                    className={`relative flex min-h-11 md:min-h-10 h-11 md:h-10 w-full items-center rounded-lg border bg-background px-3 transition-colors ${
                      isTimeInvalid
                        ? "border-rose-500 ring-1 ring-rose-500/30"
                        : "border-input hover:border-border focus-within:border-primary focus-within:ring-1 focus-within:ring-primary"
                    }`}
                  >
                    <SystemTooltip content="Abrir seletor de horário">
                      <button
                        type="button"
                        onClick={() => setIsTimeOpen((prev) => !prev)}
                        className="mr-1.5 -ml-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:text-primary transition-colors cursor-pointer shrink-0"
                        aria-label="Abrir seletor de horário"
                      >
                        <Clock className="h-4 w-4" />
                      </button>
                    </SystemTooltip>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      value={timeInput}
                      placeholder="HH:mm"
                      aria-label="Horário da tarefa"
                      onFocus={() => setIsTimeOpen(true)}
                      onClick={() => setIsTimeOpen(true)}
                      onChange={(e) => handleTimeInputChange(e.target.value)}
                      onBlur={handleTimeInputBlur}
                      onKeyDown={(e) => {
                        if (e.key === "Escape" && isTimeOpen) {
                          e.stopPropagation();
                          setIsTimeOpen(false);
                        } else if (e.key === "Enter" && isTimeOpen) {
                          e.preventDefault();
                          handleTimeInputBlur();
                          setIsTimeOpen(false);
                        } else if (e.key === "Tab") {
                          setIsTimeOpen(false);
                        }
                      }}
                      className="w-full bg-transparent text-xs font-semibold text-foreground placeholder:text-muted-foreground focus:outline-none"
                    />
                    <SystemTooltip content={isTimeOpen ? "Fechar lista de horários" : "Selecionar horário na lista"}>
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => setIsTimeOpen((prev) => !prev)}
                        className="ml-1 -mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                        aria-label="Alternar lista de horários"
                      >
                        <ChevronDown
                          className={`h-3.5 w-3.5 opacity-60 transition-transform ${
                            isTimeOpen ? "rotate-180" : ""
                          }`}
                        />
                      </button>
                    </SystemTooltip>
                  </div>
                </PopoverAnchor>
                <PopoverContent
                  className="w-[210px] p-2.5 rounded-xl shadow-xl border border-border bg-card z-[130]"
                  align="start"
                  onOpenAutoFocus={(e) => e.preventDefault()}
                  onCloseAutoFocus={(e) => e.preventDefault()}
                  onInteractOutside={(e) => {
                    if (timeAnchorRef.current?.contains(e.target as Node)) {
                      e.preventDefault();
                    }
                  }}
                >
                  <div className="grid grid-cols-2 gap-2 text-center text-xs">
                    <div>
                      <div className="text-[10px] font-bold text-muted-foreground uppercase pb-1 border-b border-border/60 mb-1">
                        Hora
                      </div>
                      <div className="h-44 overflow-y-auto space-y-0.5 scrollbar-thin pr-1">
                        {HOURS_LIST.map((h) => {
                          const isSelected = selectedHour === h;
                          return (
                            <button
                              type="button"
                              key={h}
                              onClick={() => {
                                const nextTime = `${h}:${selectedMin}`;
                                setScheduledTime(nextTime);
                                setTimeInput(nextTime);
                                setIsTimeInvalid(false);
                              }}
                              className={`w-full min-h-9 md:min-h-0 py-1.5 md:py-1 rounded-md text-xs transition-colors cursor-pointer ${
                                isSelected
                                  ? "bg-primary text-primary-foreground font-bold shadow-xs"
                                  : "text-foreground hover:bg-muted font-medium"
                              }`}
                            >
                              {h}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold text-muted-foreground uppercase pb-1 border-b border-border/60 mb-1">
                        Minuto
                      </div>
                      <div className="h-44 overflow-y-auto space-y-0.5 scrollbar-thin pr-1">
                        {MINUTES_LIST.map((m) => {
                          const isSelected = selectedMin === m;
                          return (
                            <button
                              type="button"
                              key={m}
                              onClick={() => {
                                const nextTime = `${selectedHour}:${m}`;
                                setScheduledTime(nextTime);
                                setTimeInput(nextTime);
                                setIsTimeInvalid(false);
                                setIsTimeOpen(false);
                              }}
                              className={`w-full min-h-9 md:min-h-0 py-1.5 md:py-1 rounded-md text-xs transition-colors cursor-pointer ${
                                isSelected
                                  ? "bg-primary text-primary-foreground font-bold shadow-xs"
                                  : "text-foreground hover:bg-muted font-medium"
                              }`}
                            >
                              {m}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
              {isTimeInvalid && (
                <p className="text-[11px] font-medium text-rose-500">
                  Informe um horário válido entre 00:00 e 23:59.
                </p>
              )}
            </div>

            {/* 9. Checkbox: Marcar como concluída ao criar */}
            {!isEditMode && (
              <SystemTooltip content="Cria a tarefa já marcada como concluída no histórico da negociação">
                <div className="flex min-h-10 items-center gap-2.5 py-1.5 w-fit">
                  <Checkbox
                    id="mark-task-completed"
                    checked={markAsCompleted}
                    onCheckedChange={(val) => setMarkAsCompleted(!!val)}
                    className="data-[state=checked]:bg-primary data-[state=checked]:border-primary"
                  />
                  <Label
                    htmlFor="mark-task-completed"
                    className="text-xs font-normal text-muted-foreground cursor-pointer select-none"
                  >
                    Marcar como concluída ao criar
                  </Label>
                </div>
              </SystemTooltip>
            )}
          </div>

          {/* Rodapé com botões de ação na paleta vermelha */}
          <div className="flex items-center justify-end gap-2.5 px-4 sm:px-6 py-3.5 sm:py-4 border-t border-border/80 bg-muted/20 shrink-0">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              className="min-h-11 md:min-h-8 flex-1 sm:flex-initial text-xs font-medium cursor-pointer"
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              data-tour="task-create.save"
              size="sm"
              disabled={saving || !subject.trim() || (!selectedDealId && !isEditMode)}
              className="min-h-11 md:min-h-8 flex-1 sm:flex-initial bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-xs px-5 shadow-xs cursor-pointer disabled:opacity-50"
            >
              {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {isEditMode ? "Salvar alterações" : "Criar tarefa"}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
