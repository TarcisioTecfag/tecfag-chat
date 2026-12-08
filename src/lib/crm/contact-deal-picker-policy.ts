/**
 * Regras de segurança do modal de vinculação de negociação (ContactDealModal).
 *
 * Objetivo: impedir que um contato sem negociação vinculada seja associado por
 * engano ao primeiro card global do CRM (ex.: o último card editado por outro
 * vendedor) ou a um card pertencente a outro cliente/empresa sem confirmação
 * explícita do operador.
 */

export interface AutoSelectDealParams {
  /** True apenas quando os cards vieram de vínculo direto por contactId ou accountId (nunca busca solta ou lista global). */
  hasDirectContactOrAccountMatch: boolean;
  linkedDealsCount: number;
  hasExplicitDealId: boolean;
  hasNewDealDraft: boolean;
}

export function shouldAutoSelectContactDeal(params: AutoSelectDealParams): boolean {
  return Boolean(
    params.hasDirectContactOrAccountMatch &&
    params.linkedDealsCount > 0 &&
    !params.hasExplicitDealId &&
    !params.hasNewDealDraft,
  );
}

export interface CrossClientDealCheckParams {
  dealId: string;
  isAlreadyLinkedToContact: boolean;
  contactId?: string | null;
  contactAccountId?: string | null;
  dealAccountId?: string | null;
  dealContactsCount?: number | null;
  dealParticipantContactIds?: string[] | null;
}

/**
 * Detecta se o card escolhido no modal já pertence a outro contato/empresa.
 * Cards já vinculados ao próprio contato nunca exigem alerta cruzado.
 */
export function isCrossClientDealSelection(params: CrossClientDealCheckParams): boolean {
  if (!params.dealId?.trim()) return false;
  if (params.isAlreadyLinkedToContact) return false;

  const currentContactId = params.contactId?.trim() || null;
  const currentAccountId = params.contactAccountId?.trim() || null;
  const targetAccountId = params.dealAccountId?.trim() || null;

  const participants = Array.isArray(params.dealParticipantContactIds)
    ? params.dealParticipantContactIds.map((id) => String(id || "").trim()).filter(Boolean)
    : [];

  if (participants.length > 0) {
    const hasOtherContact = currentContactId
      ? participants.some((pid) => pid !== currentContactId)
      : true;
    if (hasOtherContact) return true;
  }

  if (Number(params.dealContactsCount || 0) > 0) {
    return true;
  }

  if (targetAccountId && targetAccountId !== currentAccountId) {
    return true;
  }

  return false;
}

export interface ConfirmExistingDealParams {
  /** ID explicitamente selecionado pelo usuário (ou pré-selecionado de card já vinculado ao contato). Nunca usar preview/hover. */
  selectedDealId?: string | null;
  isAlreadyLinkedToContact: boolean;
  loadingDetail: boolean;
  requiresCrossClientConfirmation: boolean;
  crossClientConfirmed: boolean;
}

export function canConfirmExistingDealSelection(params: ConfirmExistingDealParams): boolean {
  if (!params.selectedDealId?.trim()) return false;
  if (!params.isAlreadyLinkedToContact && params.loadingDetail) return false;
  if (params.requiresCrossClientConfirmation && !params.crossClientConfirmed) return false;
  return true;
}
