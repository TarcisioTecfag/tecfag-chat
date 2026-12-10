import React, { useEffect, useState } from "react";
import { ArrowRight, ArrowRightLeft, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ManualTransferReasonFields } from "./ManualTransferReasonFields";
import {
  validateManualTransferReason,
  type ManualTransferReasonCode,
} from "@/lib/crm/manual-transfer-reason";

export interface DealOwnerTransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  itemLabel: string;
  fromOperatorName?: string | null;
  toOperatorName: string;
  submitting?: boolean;
  onConfirm: (payload: {
    transferReasonCode: ManualTransferReasonCode;
    transferReasonText: string;
  }) => void | Promise<void>;
}

export const DealOwnerTransferDialog: React.FC<DealOwnerTransferDialogProps> = ({
  open,
  onOpenChange,
  title = "Motivo da Transferência",
  itemLabel,
  fromOperatorName,
  toOperatorName,
  submitting = false,
  onConfirm,
}) => {
  const [reasonCode, setReasonCode] = useState("");
  const [reasonText, setReasonText] = useState("");

  useEffect(() => {
    if (open) {
      setReasonCode("");
      setReasonText("");
    }
  }, [open]);

  const validation = validateManualTransferReason({
    reasonCode,
    reasonText,
  });

  const handleConfirm = async () => {
    if (!validation.ok || submitting) return;
    await onConfirm({
      transferReasonCode: validation.value.reasonCode,
      transferReasonText: validation.value.reasonText,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-[480px] border-border bg-card">
        <DialogHeader>
          <div className="flex items-center gap-2.5 mb-0.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20">
              <ArrowRightLeft className="h-4.5 w-4.5" />
            </div>
            <div>
              <DialogTitle className="text-base font-bold text-foreground">{title}</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Registre o critério antes de concluir a transferência manual.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-3 py-1">
          <div className="rounded-xl border border-border/70 bg-muted/35 px-3.5 py-2.5 text-xs space-y-1.5">
            <div className="font-bold text-foreground truncate">{itemLabel}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              {fromOperatorName !== undefined && (
                <>
                  <span>
                    De:{" "}
                    <strong className="text-foreground">
                      {fromOperatorName || "Sem responsável"}
                    </strong>
                  </span>
                  <ArrowRight className="h-3 w-3 opacity-70" />
                </>
              )}
              <span>
                Para: <strong className="text-primary">{toOperatorName}</strong>
              </span>
            </div>
          </div>

          <ManualTransferReasonFields
            reasonCode={reasonCode}
            reasonText={reasonText}
            onReasonCodeChange={setReasonCode}
            onReasonTextChange={setReasonText}
            disabled={submitting}
          />
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            Cancelar
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!validation.ok || submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                Transferindo...
              </>
            ) : (
              "Confirmar Transferência"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
