import { and, asc, count, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  commercialConsultantProfiles,
  commercialGoals,
  contacts,
  conversations,
  crmAccounts,
  crmConversationDeals,
  crmDealContacts,
  crmDealProducts,
  crmDeals,
  crmPipelines,
  crmStages,
  operators,
} from "../../db/schema";
import { buildConsultantOperatorAliasMap } from "./avatar-matcher";
import { isCommercialWinStage, roundPercent, saoPauloDay } from "./metrics";
import {
  CommercialSalesPeriodError,
  computeSaleCycleDays,
  extractAccountLocation,
  getNextMonthKey,
  getPreviousMonthKey,
  isValidMonthKey,
  parseCommercialSalesPeriod,
  sortCommercialSalesChronologically,
  stepMonthKey,
  type CommercialConsultantSalesResponse,
  type CommercialSaleItem,
  type CommercialSaleProductItem,
  type CommercialSalesMonthSummary,
  type CommercialSalesPeriod,
} from "./sales-types";

export {
  CommercialSalesPeriodError,
  computeSaleCycleDays,
  extractAccountLocation,
  getNextMonthKey,
  getPreviousMonthKey,
  isValidMonthKey,
  parseCommercialSalesPeriod,
  sortCommercialSalesChronologically,
  stepMonthKey,
  type CommercialConsultantSalesResponse,
  type CommercialSaleItem,
  type CommercialSaleProductItem,
  type CommercialSalesMonthSummary,
  type CommercialSalesPeriod,
};

export async function getCommercialConsultantSales(
  tenantId: string,
  operatorId: string,
  options?: { month?: string | null; now?: Date },
): Promise<CommercialConsultantSalesResponse> {
  const now = options?.now ?? new Date();
  const today = saoPauloDay(now);
  const currentMonth = today.slice(0, 7);
  const previousMonth = getPreviousMonthKey(currentMonth);
  const period = parseCommercialSalesPeriod(options?.month, currentMonth);

  const [allOperators, stageRows, pipelineRows, profileRows, goalRows] = await Promise.all([
    db
      .select({ id: operators.id, name: operators.name, avatar: operators.avatar })
      .from(operators)
      .where(eq(operators.tenantId, tenantId)),
    db
      .select({
        id: crmStages.id,
        name: crmStages.name,
        pipelineId: crmStages.pipelineId,
        isWinStage: crmStages.isWinStage,
      })
      .from(crmStages)
      .where(eq(crmStages.tenantId, tenantId)),
    db
      .select({ id: crmPipelines.id, name: crmPipelines.name })
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId)),
    db
      .select({ division: commercialConsultantProfiles.division })
      .from(commercialConsultantProfiles)
      .where(
        and(
          eq(commercialConsultantProfiles.tenantId, tenantId),
          eq(commercialConsultantProfiles.operatorId, operatorId),
        ),
      )
      .limit(1),
    period.mode === "month"
      ? db
          .select({
            targetValue: commercialGoals.targetValue,
            conversionRate: commercialGoals.conversionRate,
          })
          .from(commercialGoals)
          .where(
            and(
              eq(commercialGoals.tenantId, tenantId),
              eq(commercialGoals.operatorId, operatorId),
              eq(commercialGoals.month, period.month),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  const stageMap = new Map(stageRows.map((s) => [s.id, s]));
  const pipelineMap = new Map(pipelineRows.map((p) => [p.id, p.name]));

  const operator = allOperators.find((o) => o.id === operatorId);
  const aliasResolution = operator
    ? buildConsultantOperatorAliasMap(
        [{ operatorId: operator.id, name: operator.name }],
        allOperators.map((o) => ({ id: o.id, name: o.name })),
      )
    : null;
  const effectiveOperatorIds = aliasResolution
    ? aliasResolution.byCanonicalId.get(operatorId) || [operatorId]
    : [operatorId];

  const winStageIdsArray = stageRows.filter((s) => isCommercialWinStage(s)).map((s) => s.id);
  const effectiveCloseDateExpr = sql`COALESCE(${crmDeals.closedAt}, ${crmDeals.createdAt})`;
  const spTimestampExpr = sql`((${effectiveCloseDateExpr} AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')`;
  const monthExpr = sql<string>`to_char(${spTimestampExpr}, 'YYYY-MM')`;
  const dayExpr = sql<string>`to_char(${spTimestampExpr}, 'YYYY-MM-DD')`;
  const timeExpr = sql<string>`to_char(${spTimestampExpr}, 'HH24:MI')`;

  const baseWonCondition = and(
    eq(crmDeals.tenantId, tenantId),
    inArray(crmDeals.operatorId, effectiveOperatorIds),
    or(
      eq(crmDeals.status, "won"),
      winStageIdsArray.length
        ? and(eq(crmDeals.status, "open"), inArray(crmDeals.stageId, winStageIdsArray))
        : undefined,
    ),
  );

  let periodCondition = baseWonCondition;
  if (period.mode === "month") {
    const monthStart = `${period.month}-01`;
    const nextMonthStart = `${getNextMonthKey(period.month)}-01`;
    periodCondition = and(
      baseWonCondition,
      sql`(${spTimestampExpr})::date >= ${monthStart}::date`,
      sql`(${spTimestampExpr})::date < ${nextMonthStart}::date`,
    );
  }

  const maxRows = period.mode === "all" ? 1000 : 500;

  const [monthSummaryRows, periodAggregateRows, rawDeals] = await Promise.all([
    db
      .select({
        month: monthExpr,
        count: count(),
        totalValue: sql<string>`COALESCE(SUM(${crmDeals.value}), 0)`,
      })
      .from(crmDeals)
      .where(baseWonCondition)
      .groupBy(monthExpr)
      .orderBy(desc(monthExpr)),
    db
      .select({
        count: count(),
        totalValue: sql<string>`COALESCE(SUM(${crmDeals.value}), 0)`,
        highestSaleValue: sql<string>`COALESCE(MAX(${crmDeals.value}), 0)`,
      })
      .from(crmDeals)
      .where(periodCondition),
    db
      .select({
        id: crmDeals.id,
        title: crmDeals.title,
        value: crmDeals.value,
        status: crmDeals.status,
        pipelineId: crmDeals.pipelineId,
        stageId: crmDeals.stageId,
        source: crmDeals.source,
        campaign: crmDeals.campaign,
        entryChannel: crmDeals.entryChannel,
        rating: crmDeals.rating,
        rdDealId: crmDeals.rdDealId,
        createdAt: crmDeals.createdAt,
        closedAt: crmDeals.closedAt,
        closedDay: dayExpr,
        closedMonth: monthExpr,
        closedTime: timeExpr,
        accountId: crmDeals.accountId,
        accountName: crmAccounts.name,
        accountTradeName: crmAccounts.tradeName,
        accountDocument: crmAccounts.document,
        accountDocumentType: crmAccounts.documentType,
        accountType: crmAccounts.type,
        accountPhone: crmAccounts.phone,
        accountEmail: crmAccounts.email,
        accountAddress: crmAccounts.address,
      })
      .from(crmDeals)
      .leftJoin(
        crmAccounts,
        and(eq(crmAccounts.id, crmDeals.accountId), eq(crmAccounts.tenantId, tenantId)),
      )
      .where(periodCondition)
      .orderBy(desc(effectiveCloseDateExpr), desc(crmDeals.id))
      .limit(maxRows),
  ]);

  const dealIds = rawDeals.map((d) => d.id);

  type ContactInfo = {
    contactId: string;
    contactName: string | null;
    contactPhone: string | null;
    contactEmail: string | null;
    contactRole: string | null;
  };

  const dealPrimaryContactMap = new Map<string, ContactInfo>();
  const dealContactCountMap = new Map<string, number>();
  const dealConvMap = new Map<string, string>();
  const contactConvMap = new Map<string, string>();
  const dealProductsMap = new Map<string, CommercialSaleProductItem[]>();

  if (dealIds.length > 0) {
    const [dealContactsRows, convDealRows, dealProductRows] = await Promise.all([
      db
        .select({
          dealId: crmDealContacts.dealId,
          contactId: crmDealContacts.contactId,
          role: crmDealContacts.role,
          isPrimary: crmDealContacts.isPrimary,
          contactName: contacts.name,
          contactPhone: contacts.phone,
          contactEmail: contacts.email,
        })
        .from(crmDealContacts)
        .innerJoin(
          contacts,
          and(eq(contacts.id, crmDealContacts.contactId), eq(contacts.tenantId, tenantId)),
        )
        .where(
          and(eq(crmDealContacts.tenantId, tenantId), inArray(crmDealContacts.dealId, dealIds)),
        )
        .orderBy(desc(crmDealContacts.isPrimary), asc(crmDealContacts.createdAt)),
      db
        .select({
          dealId: crmConversationDeals.dealId,
          conversationId: crmConversationDeals.conversationId,
        })
        .from(crmConversationDeals)
        .where(
          and(
            eq(crmConversationDeals.tenantId, tenantId),
            inArray(crmConversationDeals.dealId, dealIds),
            eq(crmConversationDeals.isActive, true),
          ),
        )
        .orderBy(desc(crmConversationDeals.createdAt)),
      db
        .select({
          id: crmDealProducts.id,
          dealId: crmDealProducts.dealId,
          name: crmDealProducts.name,
          quantity: crmDealProducts.quantity,
          totalPrice: crmDealProducts.totalPrice,
        })
        .from(crmDealProducts)
        .where(
          and(eq(crmDealProducts.tenantId, tenantId), inArray(crmDealProducts.dealId, dealIds)),
        )
        .orderBy(asc(crmDealProducts.createdAt)),
    ]);

    for (const row of dealContactsRows) {
      dealContactCountMap.set(row.dealId, (dealContactCountMap.get(row.dealId) || 0) + 1);
      if (!dealPrimaryContactMap.has(row.dealId)) {
        dealPrimaryContactMap.set(row.dealId, {
          contactId: row.contactId,
          contactName: row.contactName,
          contactPhone: row.contactPhone,
          contactEmail: row.contactEmail,
          contactRole: row.role,
        });
      }
    }

    for (const row of convDealRows) {
      if (!dealConvMap.has(row.dealId)) {
        dealConvMap.set(row.dealId, row.conversationId);
      }
    }

    for (const row of dealProductRows) {
      const list = dealProductsMap.get(row.dealId) || [];
      list.push({
        id: row.id,
        name: row.name,
        quantity: Number(row.quantity ?? 1),
        totalPrice: Number(row.totalPrice ?? 0),
      });
      dealProductsMap.set(row.dealId, list);
    }

    // Fallback: para cards com empresa vinculada mas sem participante explícito em crm_deal_contacts,
    // buscar contato associado à mesma conta dentro do tenant.
    const accountIdsWithoutContact = Array.from(
      new Set(
        rawDeals
          .filter((d) => d.accountId && !dealPrimaryContactMap.has(d.id))
          .map((d) => d.accountId as string),
      ),
    );

    if (accountIdsWithoutContact.length > 0) {
      const accountContactsRows = await db
        .select({
          id: contacts.id,
          accountId: contacts.accountId,
          name: contacts.name,
          phone: contacts.phone,
          email: contacts.email,
        })
        .from(contacts)
        .where(
          and(
            eq(contacts.tenantId, tenantId),
            inArray(contacts.accountId, accountIdsWithoutContact),
          ),
        )
        .orderBy(desc(contacts.updatedAt));

      const accountContactMap = new Map<string, ContactInfo>();
      for (const c of accountContactsRows) {
        if (c.accountId && !accountContactMap.has(c.accountId)) {
          accountContactMap.set(c.accountId, {
            contactId: c.id,
            contactName: c.name,
            contactPhone: c.phone,
            contactEmail: c.email,
            contactRole: null,
          });
        }
      }

      for (const deal of rawDeals) {
        if (deal.accountId && !dealPrimaryContactMap.has(deal.id)) {
          const fallbackContact = accountContactMap.get(deal.accountId);
          if (fallbackContact) {
            dealPrimaryContactMap.set(deal.id, fallbackContact);
          }
        }
      }
    }

    // Fallback de conversa pelo contato principal quando não há vínculo ativo direto
    const contactIdsToResolve = Array.from(
      new Set(
        rawDeals
          .filter((d) => !dealConvMap.has(d.id))
          .map((d) => dealPrimaryContactMap.get(d.id)?.contactId)
          .filter((id): id is string => Boolean(id)),
      ),
    );

    if (contactIdsToResolve.length > 0) {
      const convRows = await db
        .select({
          id: conversations.id,
          contactId: conversations.contactId,
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.tenantId, tenantId),
            inArray(conversations.contactId, contactIdsToResolve),
          ),
        )
        .orderBy(desc(conversations.updatedAt));

      for (const conv of convRows) {
        if (conv.contactId && !contactConvMap.has(conv.contactId)) {
          contactConvMap.set(conv.contactId, conv.id);
        }
      }
    }
  }

  const sales: CommercialSaleItem[] = rawDeals.map((deal) => {
    const effectiveClosedAt = deal.closedAt ?? deal.createdAt;
    const contactInfo = dealPrimaryContactMap.get(deal.id) ?? null;
    const totalContacts = dealContactCountMap.get(deal.id) || (contactInfo ? 1 : 0);
    const resolvedConvId =
      dealConvMap.get(deal.id) ||
      (contactInfo?.contactId ? contactConvMap.get(contactInfo.contactId) || null : null);
    const stageInfo = stageMap.get(deal.stageId);
    const location = extractAccountLocation(deal.accountAddress);
    const closedDay =
      deal.closedDay || (effectiveClosedAt ? saoPauloDay(effectiveClosedAt) : today);
    const closedMonth = deal.closedMonth || closedDay.slice(0, 7);
    const closedTime = deal.closedTime || "00:00";

    const displayAccountName = deal.accountTradeName || deal.accountName || null;
    const legalAccountName =
      deal.accountName && deal.accountTradeName && deal.accountName !== deal.accountTradeName
        ? deal.accountName
        : null;

    return {
      id: deal.id,
      title: deal.title,
      value: Number(deal.value ?? 0),
      status: deal.status,
      pipelineId: deal.pipelineId,
      pipelineName: pipelineMap.get(deal.pipelineId) ?? null,
      stageId: deal.stageId,
      stageName: stageInfo?.name ?? null,
      source: deal.source ?? null,
      campaign: deal.campaign ?? null,
      entryChannel: deal.entryChannel ?? null,
      rating: Number(deal.rating ?? 0),
      rdDealId: deal.rdDealId ?? null,
      createdAt: deal.createdAt ? deal.createdAt.toISOString() : null,
      closedAt: effectiveClosedAt ? effectiveClosedAt.toISOString() : null,
      closedDay,
      closedMonth,
      closedTime,
      hasExplicitClosedAt: deal.closedAt !== null,
      cycleDays: computeSaleCycleDays(deal.createdAt, effectiveClosedAt),
      accountId: deal.accountId ?? null,
      accountName: displayAccountName,
      accountLegalName: legalAccountName,
      accountDocument: deal.accountDocument ?? null,
      accountDocumentType: deal.accountDocumentType ?? null,
      accountType: deal.accountType ?? null,
      accountPhone: deal.accountPhone ?? null,
      accountEmail: deal.accountEmail ?? null,
      accountCity: location.city,
      accountState: location.state,
      contactId: contactInfo?.contactId ?? null,
      contactName: contactInfo?.contactName ?? null,
      contactPhone: contactInfo?.contactPhone || deal.accountPhone || null,
      contactEmail: contactInfo?.contactEmail || deal.accountEmail || null,
      contactRole: contactInfo?.contactRole ?? null,
      additionalContactsCount: Math.max(0, totalContacts - 1),
      conversationId: resolvedConvId,
      products: dealProductsMap.get(deal.id) || [],
    };
  });

  const orderedSales = sortCommercialSalesChronologically(sales, "desc");

  const availableMonths: CommercialSalesMonthSummary[] = monthSummaryRows
    .filter((row) => Boolean(row.month) && isValidMonthKey(row.month))
    .map((row) => ({
      month: row.month,
      count: Number(row.count ?? 0),
      totalValue: Number(row.totalValue ?? 0),
    }));

  const salesCount = Number(periodAggregateRows[0]?.count ?? orderedSales.length);
  const totalValue = Number(periodAggregateRows[0]?.totalValue ?? 0);
  const highestSaleValue = Number(periodAggregateRows[0]?.highestSaleValue ?? 0);
  const averageTicket = salesCount > 0 ? totalValue / salesCount : 0;

  const activeDaysSet = new Set(orderedSales.map((s) => s.closedDay).filter(Boolean));
  const activeMonthsSet = new Set(orderedSales.map((s) => s.closedMonth).filter(Boolean));

  const goalConfigured = period.mode === "month" && goalRows.length > 0;
  const goalTargetValue = goalConfigured ? Number(goalRows[0]?.targetValue ?? 0) : 0;
  const goalAttainmentPercent =
    goalTargetValue > 0 ? roundPercent((totalValue / goalTargetValue) * 100, 1) : 0;

  const allTimeSalesCount = availableMonths.reduce((acc, m) => acc + m.count, 0);
  const allTimeTotalValue = availableMonths.reduce((acc, m) => acc + m.totalValue, 0);
  const earliestMonth =
    availableMonths.length > 0 ? availableMonths[availableMonths.length - 1].month : null;

  return {
    asOf: now.toISOString(),
    today,
    currentMonth,
    previousMonth,
    periodMode: period.mode,
    month: period.month,
    consultant: {
      id: operatorId,
      name: operator?.name ?? "Consultor",
      avatar: operator?.avatar ?? null,
      division: profileRows[0]?.division ?? null,
    },
    summary: {
      salesCount,
      totalValue,
      averageTicket,
      highestSaleValue,
      activeDaysCount: activeDaysSet.size,
      activeMonthsCount: period.mode === "all" ? availableMonths.length : activeMonthsSet.size,
      goalConfigured,
      goalTargetValue,
      goalAttainmentPercent,
      allTimeSalesCount,
      allTimeTotalValue,
      earliestMonth,
      truncated: salesCount > orderedSales.length,
    },
    availableMonths,
    sales: orderedSales,
  };
}
