import React, { useEffect, useState } from "react";
import { CheckCircle2, XCircle, X, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { Checkbox } from "@/components/ui/checkbox";
import { CatalogSelect } from "./CatalogSelect";
import { isRetentionOutcome, type PipelineMode } from "@/lib/crm/service-pipeline-policy";

interface StageTerminalConfirmDialogProps {
  isOpen: boolean;
  type: "win" | "loss";
  stageName: string;
  pipelineId?: string | null;
  pipelineMode?: PipelineMode;
  requireResolutionOutcome?: boolean;
  stageId?: string | null;
  dealTitle: string;
  currentValue?: string | number | null;
  onConfirm: (data: {
    status: "won" | "lost";
    lossReason?: string;
    resolutionOutcome?: string;
    isRetentionSaved?: boolean;
    value?: string | number | null;
  }) => void;
  onCancel: () => void;
}

export function StageTerminalConfirmDialog({
  isOpen,
  type,
  stageName,
  pipelineId,
  pipelineMode = "commercial",
  requireResolutionOutcome = true,
  stageId,
  dealTitle,
  currentValue,
  onConfirm,
  onCancel,
}: StageTerminalConfirmDialogProps) {
  const [lossReason, setLossReason] = useState("");
  const [resolutionOutcome, setResolutionOutcome] = useState("");
  const [isRetentionSaved, setIsRetentionSaved] = useState(false);
  const [finalValue, setFinalValue] = useState(currentValue ? String(currentValue) : "");

  useEffect(() => {
    if (isOpen) {
      setLossReason("");
      setResolutionOutcome("");
      setIsRetentionSaved(false);
      setFinalValue(currentValue ? String(currentValue) : "");
    }
  }, [isOpen, currentValue, stageId, type]);

  if (!isOpen) return null;

  const isServiceMode = pipelineMode === "service";
  const isWin = type === "win";
  const canConfirmLoss = Boolean(lossReason.trim());
  const needsOutcome = isServiceMode && isWin && requireResolutionOutcome;
  const canConfirmWin = !needsOutcome || Boolean(resolutionOutcome.trim());
  const canSubmit = isWin ? canConfirmWin : canConfirmLoss;

  const handleResolutionChange = (val: string) => {
    setResolutionOutcome(val);
    if (isRetentionOutcome(val)) {
      setIsRetentionSaved(true);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isWin) {
      if (isServiceMode) {
        const trimmedOutcome = resolutionOutcome.trim();
        if (needsOutcome && !trimmedOutcome) {
          toast.error("Selecione o desfecho da resolução antes de finalizar o chamado.");
          return;
        }
        onConfirm({
          status: "won",
          resolutionOutcome: trimmedOutcome || undefined,
          isRetentionSaved: isRetentionSaved || isRetentionOutcome(trimmedOutcome),
        });
      } else {
        onConfirm({
          status: "won",
          value: finalValue ? finalValue : currentValue,
        });
      }
    } else {
      const trimmedReason = lossReason.trim();
      if (!trimmedReason) {
        toast.error(
          isServiceMode
            ? "Selecione o motivo do cancelamento antes de confirmar."
            : "Selecione o motivo de perda antes de confirmar.",
        );
        return;
      }
      onConfirm({
        status: "lost",
        lossReason: trimmedReason,
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs animate-in fade-in">
      <div
        data-tour="crm.terminal-dialog"
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-2xl space-y-4"
      >
        <button
          type="button"
          onClick={onCancel}
          className="absolute right-4 top-4 rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              isServiceMode
                ? isWin
                  ? "bg-primary/12 text-primary"
                  : "bg-destructive/12 text-destructive"
                : isWin
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : "bg-red-500/15 text-red-600 dark:text-red-400"
            }`}
          >
            {isWin ? <CheckCircle2 className="h-6 w-6" /> : <XCircle className="h-6 w-6" />}
          </div>
          <div>
            <h3 className="text-sm font-bold text-foreground">
              {isServiceMode
                ? isWin
                  ? "Finalizar Chamado / Atendimento"
                  : "Cancelar / Encerrar como Improcedente"
                : isWin
                  ? "Confirmar Ganho da Negociação"
                  : "Confirmar Perda da Negociação"}
            </h3>
            <p className="text-xs text-muted-foreground">
              Etapa terminal: <span className="font-semibold text-foreground">{stageName}</span>
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-border/60 bg-muted/30 p-3 text-xs">
          <p className="font-semibold text-foreground line-clamp-1">{dealTitle}</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {isWin ? (
            isServiceMode ? (
              <div className="space-y-3">
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-foreground">
                    Desfecho da Resolução{" "}
                    {needsOutcome && <span className="text-red-500">*</span>}
                  </label>
                  <CatalogSelect
                    kind="resolution_outcome"
                    value={resolutionOutcome}
                    onChange={handleResolutionChange}
                    pipelineId={pipelineId}
                    stageId={stageId}
                    placeholder={
                      needsOutcome
                        ? "Selecione o desfecho da resolução *"
                        : "Selecione o desfecho da resolução (opcional)"
                    }
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>

                <label className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/30 p-3 cursor-pointer">
                  <Checkbox
                    checked={isRetentionSaved}
                    onCheckedChange={(checked) => setIsRetentionSaved(Boolean(checked))}
                    className="mt-0.5"
                  />
                  <div className="space-y-0.5">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                      Cliente retido / Devolução revertida
                    </span>
                    <p className="text-[11px] text-muted-foreground">
                      Marque quando o atendimento evitou devolução, cancelamento ou reverteu um cliente insatisfeito.
                    </p>
                  </div>
                </label>

                <p className="text-[11px] text-muted-foreground">
                  Ao confirmar, o chamado será marcado como <strong>Finalizado</strong>, encerrando o relógio de SLA e registrando o tempo líquido de resolução.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <label className="text-xs font-semibold text-foreground">
                  Valor Final Fechado (R$)
                </label>
                <input
                  type="text"
                  value={finalValue}
                  onChange={(e) => setFinalValue(e.target.value)}
                  placeholder="Ex: 5000.00"
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                />
                <p className="text-[11px] text-muted-foreground">
                  Ao confirmar, o status da negociação será alterado para <strong>Vendido (Won)</strong> com data de fechamento registrada.
                </p>
              </div>
            )
          ) : (
            <div className="space-y-2">
              <label className="text-xs font-semibold text-foreground">
                {isServiceMode ? "Motivo do Cancelamento" : "Motivo da Perda"}{" "}
                <span className="text-red-500">*</span>
              </label>
              <CatalogSelect
                kind={isServiceMode ? "cancel_reason" : "loss_reason"}
                value={lossReason}
                onChange={setLossReason}
                pipelineId={pipelineId}
                stageId={stageId}
                placeholder={
                  isServiceMode
                    ? "Selecione o motivo do cancelamento *"
                    : "Selecione o motivo de perda *"
                }
                className="w-full rounded-xl border border-input bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <p className="text-[11px] text-muted-foreground">
                {isServiceMode ? (
                  <>
                    É obrigatório informar o motivo antes de encerrar. Ao confirmar, o chamado será marcado como <strong>Cancelado</strong> e auditado no histórico.
                  </>
                ) : (
                  <>
                    É obrigatório selecionar um motivo de perda antes de confirmar. Ao confirmar, o status será alterado para <strong>Perdido (Lost)</strong> e auditado no histórico da negociação.
                  </>
                )}
              </p>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-xl border border-border px-4 py-2 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer transition-colors"
            >
              Cancelar
            </button>
            <SystemTooltip
              content={
                !canSubmit
                  ? isWin
                    ? "Selecione o desfecho da resolução antes de confirmar"
                    : isServiceMode
                      ? "Selecione o motivo do cancelamento antes de confirmar"
                      : "Selecione um motivo de perda antes de confirmar"
                  : isServiceMode
                    ? isWin
                      ? "Confirmar finalização do chamado"
                      : "Confirmar cancelamento do chamado"
                    : isWin
                      ? "Confirmar ganho da negociação"
                      : "Confirmar perda da negociação"
              }
            >
              <button
                type="submit"
                disabled={!canSubmit}
                className={`rounded-xl px-4 py-2 text-xs font-bold shadow-sm transition-opacity cursor-pointer hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed ${
                  isServiceMode
                    ? isWin
                      ? "bg-primary text-primary-foreground"
                      : "bg-destructive text-destructive-foreground"
                    : isWin
                      ? "bg-emerald-600 text-white hover:bg-emerald-700"
                      : "bg-red-600 text-white hover:bg-red-700"
                }`}
              >
                {isServiceMode
                  ? isWin
                    ? "Finalizar Chamado"
                    : "Confirmar Cancelamento"
                  : isWin
                    ? "Confirmar Ganho"
                    : "Confirmar Perda"}
              </button>
            </SystemTooltip>
          </div>
        </form>
      </div>
    </div>
  );
}
