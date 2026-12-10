import React from "react";
import { AlertCircle } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  MANUAL_TRANSFER_REASONS,
  MIN_MANUAL_TRANSFER_TEXT_LENGTH,
} from "@/lib/crm/manual-transfer-reason";

export interface ManualTransferReasonFieldsProps {
  reasonCode: string;
  reasonText: string;
  onReasonCodeChange: (code: string) => void;
  onReasonTextChange: (text: string) => void;
  required?: boolean;
  disabled?: boolean;
  compact?: boolean;
  heading?: string;
  helperText?: string;
}

export const ManualTransferReasonFields: React.FC<ManualTransferReasonFieldsProps> = ({
  reasonCode,
  reasonText,
  onReasonCodeChange,
  onReasonTextChange,
  required = true,
  disabled = false,
  compact = false,
  heading = "Motivo da transferência",
  helperText = "Selecione um motivo da lista e complemente por escrito para registrar no histórico do card e do atendimento.",
}) => {
  const trimmedLen = reasonText.trim().length;
  const textOk = trimmedLen >= MIN_MANUAL_TRANSFER_TEXT_LENGTH;

  return (
    <div
      className={`rounded-xl border border-amber-500/40 bg-amber-500/8 ${
        compact ? "p-2.5 space-y-2" : "p-3.5 space-y-2.5"
      }`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-[11px] font-extrabold uppercase tracking-wide text-amber-900 dark:text-amber-200 inline-flex items-center gap-1.5">
          <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-300 shrink-0" />
          <span>{heading}</span>
        </span>
        {required && (
          <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
            Obrigatório
          </span>
        )}
      </div>

      {helperText && (
        <p className="text-[11px] text-amber-900/80 dark:text-amber-200/80 leading-snug">
          {helperText}
        </p>
      )}

      <div className="space-y-1">
        <label className="text-[10px] font-bold uppercase tracking-wide text-foreground/90 block">
          Por que você está transferindo este lead? {required ? "*" : "(opcional)"}
        </label>
        <Select
          value={reasonCode || undefined}
          onValueChange={onReasonCodeChange}
          disabled={disabled}
        >
          <SelectTrigger className="h-9 text-xs rounded-xl bg-card border-amber-500/40">
            <SelectValue placeholder="Selecione o motivo da transferência..." />
          </SelectTrigger>
          <SelectContent>
            {MANUAL_TRANSFER_REASONS.map((item) => (
              <SelectItem key={item.code} value={item.code} className="text-xs">
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label className="text-[10px] font-bold uppercase tracking-wide text-foreground/90">
            Complemento escrito {required ? "*" : "(opcional)"}
          </label>
          <span
            className={`text-[10px] font-semibold ${
              textOk
                ? "text-emerald-700 dark:text-emerald-300"
                : "text-amber-800 dark:text-amber-300"
            }`}
          >
            {trimmedLen}/{MIN_MANUAL_TRANSFER_TEXT_LENGTH}+ caracteres
          </span>
        </div>
        <textarea
          value={reasonText}
          onChange={(e) => onReasonTextChange(e.target.value)}
          disabled={disabled}
          rows={compact ? 2 : 3}
          placeholder="Explique o critério da transferência (ex.: perfil da máquina, solicitação do cliente, redistribuição)..."
          className="w-full rounded-xl border border-amber-500/40 bg-card px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-amber-500/35 resize-none disabled:opacity-50"
        />
      </div>
    </div>
  );
};
