/**
 * Backfill idempotente de saneamento do histórico, autoria e espelhamento de triagem nos cards do CRM.
 *
 * Operações (todas estritamente isoladas por tenant_id):
 *   1. Limpa operator_id falso em notas importadas do RD Station (note-rd-* / "(RD Station)").
 *   2. Insere evento `created` (origin: "import_rd") na data original para cards deal-rd-* / import_rd sem evento created.
 *   3. Gera notas `note-rd-*` (operator_id = NULL) para cards deal-rd-* (ex.: FUNIL SDR) que possuem texto em custom_fields mas não tinham nota.
 *   4. Re-espelha em crm_deal_activities os briefings finais (`BRIEFING FINAL DA TRIAGEM`) e resumos de aprovação (`note-fappr-*`)
 *      já existentes em `messages` (is_internal_note = true) que ficaram de fora dos cards nativos.
 *   5. Corrige eventos `ev-rd-merge-*` (`rd_webhook_dedup_sdr`) para `operator_id = NULL`, `actor_name = 'RD Marketing'`, `source_channel = 'webhook'`.
 *   6. Corrige eventos humanos em `crm_deal_events` com `operator_id IS NOT NULL` que tiveram `actor_name` / `metadata->>'actorName'` gravado como `'Sistema'`.
 *
 * Uso CLI:
 *   node scripts/backfill-crm-history-and-authorship.mjs --tenant=tecfag --dry-run
 *   node scripts/backfill-crm-history-and-authorship.mjs --tenant=tecfag --apply
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

function extractRdNoteFromCustomFields(cf) {
  if (!cf || typeof cf !== "object") return null;
  const get = (...keys) => {
    for (const k of keys) {
      const v = cf[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return "";
  };
  const infoComp = get(
    "cf-tf-deal-info-complementares",
    "Informações Complementares",
    "INFORMAÇÕES COMPLEMENTARES",
  );
  const preAnalise = get("cf-tf-deal-pre-analise", "Pré-Análise", "PRÉ-ANÁLISE", "PRÉ-ANÁLISE ");
  const descRd = get("cf-tf-deal-descricao", "Descrição", "DESCRIÇÃO");
  const lossNote = get(
    "cf-tf-deal-anotacao-perda",
    "Anotação do Motivo de Perda",
    "Anotação do motivo de perda",
  );

  const parts = [];
  if (infoComp) parts.push(infoComp);
  if (preAnalise && preAnalise !== infoComp) parts.push(`Pré-Análise: ${preAnalise}`);
  if (descRd && descRd !== infoComp) parts.push(`Descrição: ${descRd}`);
  if (lossNote) parts.push(`Anotação de perda: ${lossNote}`);
  return parts.length > 0 ? parts.join("\n\n") : null;
}

export async function runCrmHistoryAndAuthorshipBackfill(
  sql,
  { tenantId = "tecfag", applyMode = false } = {},
) {
  if (!tenantId || !/^[a-z0-9_-]+$/i.test(tenantId)) {
    throw new Error(`Tenant inválido: ${tenantId}`);
  }
  const personaName = tenantId === "valem" ? "Valentina" : "Fagner";

  console.log(
    `[backfill-crm-history] Iniciando (tenant=${tenantId}, mode=${applyMode ? "APPLY" : "DRY-RUN"})...`,
  );

  if (applyMode) {
    const existingAuditCols = await sql`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'crm_deal_events'
        AND column_name IN ('actor_type', 'source_channel', 'actor_name')
    `;
    if (existingAuditCols.length < 3) {
      await sql`
        ALTER TABLE crm_deal_events
          ADD COLUMN IF NOT EXISTS actor_type text,
          ADD COLUMN IF NOT EXISTS source_channel text,
          ADD COLUMN IF NOT EXISTS actor_name text
      `;
    }
  }

  const summary = {
    tenantId,
    mode: applyMode ? "apply" : "dry_run",
    op1_rdNotesClearedOperator: 0,
    op2_rdDealsMissingCreatedEvent: 0,
    op2_rdCreatedEventsInserted: 0,
    op3_rdDealsMissingNoteWithCustomFields: 0,
    op3_rdNotesInsertedFromCustomFields: 0,
    op4a_briefingNotesMissingOnDeal: 0,
    op4a_briefingNotesMirrored: 0,
    op4b_approvalNotesMissingOnDeal: 0,
    op4b_approvalNotesMirrored: 0,
    op5_rdMergeEventsFixed: 0,
    op6_humanSistemaEventsFixed: 0,
  };

  // ── OP 1: Limpar operator_id falso em notas importadas do RD Station (note-rd-*) ──
  const [op1Count] = await sql`
    SELECT COUNT(*)::int AS cnt
    FROM crm_deal_activities
    WHERE tenant_id = ${tenantId}
      AND (id LIKE 'note-rd-%' OR title ILIKE '%(RD Station)%')
      AND operator_id IS NOT NULL
  `;
  summary.op1_rdNotesClearedOperator = op1Count.cnt;
  if (applyMode && op1Count.cnt > 0) {
    const updated = await sql`
      UPDATE crm_deal_activities
      SET operator_id = NULL
      WHERE tenant_id = ${tenantId}
        AND (id LIKE 'note-rd-%' OR title ILIKE '%(RD Station)%')
        AND operator_id IS NOT NULL
    `;
    summary.op1_rdNotesClearedOperator = updated.count ?? op1Count.cnt;
  }

  // ── OP 2: Evento `created` para cards RD Station sem evento de criação ──
  const [op2Count] = await sql`
    SELECT COUNT(*)::int AS cnt
    FROM crm_deals d
    WHERE d.tenant_id = ${tenantId}
      AND (d.id LIKE 'deal-rd-%' OR d.entry_channel = 'import_rd')
      AND NOT EXISTS (
        SELECT 1
        FROM crm_deal_events e
        WHERE e.tenant_id = d.tenant_id
          AND e.deal_id = d.id
          AND e.event_type = 'created'
      )
  `;
  summary.op2_rdDealsMissingCreatedEvent = op2Count.cnt;
  if (applyMode && op2Count.cnt > 0) {
    const inserted = await sql`
      INSERT INTO crm_deal_events (
        id,
        tenant_id,
        deal_id,
        event_type,
        to_stage_id,
        to_status,
        metadata,
        operator_id,
        actor_type,
        source_channel,
        actor_name,
        created_at
      )
      SELECT
        'ev-rd-import-created-' || d.id,
        d.tenant_id,
        d.id,
        'created',
        d.stage_id,
        d.status,
        jsonb_build_object(
          'origin', 'import_rd',
          'sourceChannel', 'import',
          'actorType', 'system',
          'actorName', 'RD Station (Importação)',
          'rdDealId', COALESCE(d.rd_deal_id, REPLACE(d.id, 'deal-rd-', '')),
          'title', d.title,
          'pipelineId', d.pipeline_id,
          'stageId', d.stage_id
        ),
        NULL,
        'system',
        'import',
        'RD Station (Importação)',
        d.created_at
      FROM crm_deals d
      WHERE d.tenant_id = ${tenantId}
        AND (d.id LIKE 'deal-rd-%' OR d.entry_channel = 'import_rd')
        AND NOT EXISTS (
          SELECT 1
          FROM crm_deal_events e
          WHERE e.tenant_id = d.tenant_id
            AND e.deal_id = d.id
            AND e.event_type = 'created'
        )
      ON CONFLICT (id) DO NOTHING
    `;
    summary.op2_rdCreatedEventsInserted = inserted.count ?? 0;
  }

  // ── OP 3: Notas `note-rd-*` a partir de custom_fields para cards RD sem nota (ex.: FUNIL SDR) ──
  const rdDealsMissingNote = await sql`
    SELECT d.id, d.rd_deal_id, d.operator_id, d.custom_fields, d.created_at
    FROM crm_deals d
    WHERE d.tenant_id = ${tenantId}
      AND (d.id LIKE 'deal-rd-%' OR d.entry_channel = 'import_rd')
      AND d.custom_fields IS NOT NULL
      AND d.custom_fields <> '{}'::jsonb
      AND NOT EXISTS (
        SELECT 1
        FROM crm_deal_activities a
        WHERE a.tenant_id = d.tenant_id
          AND a.deal_id = d.id
          AND (a.id LIKE 'note-rd-%' OR a.title ILIKE '%(RD Station)%')
      )
  `;

  const op3Rows = [];
  for (const d of rdDealsMissingNote) {
    const text = extractRdNoteFromCustomFields(d.custom_fields);
    if (!text) continue;
    const rdSuffix = d.rd_deal_id || d.id.replace(/^deal-rd-/, "");
    op3Rows.push({
      id: `note-rd-${rdSuffix}`,
      tenant_id: tenantId,
      deal_id: d.id,
      type: "note",
      title: "Histórico / Informações Complementares (RD Station)",
      description: text,
      status: "completed",
      completed_at: d.created_at,
      operator_id: null,
      assigned_to_operator_id: d.operator_id || null,
      created_at: d.created_at,
      updated_at: d.created_at,
    });
  }
  summary.op3_rdDealsMissingNoteWithCustomFields = op3Rows.length;
  if (applyMode && op3Rows.length > 0) {
    const BATCH = 300;
    let totalIns = 0;
    for (let i = 0; i < op3Rows.length; i += BATCH) {
      const slice = op3Rows.slice(i, i + BATCH);
      const res = await sql`
        INSERT INTO crm_deal_activities ${sql(
          slice,
          "id",
          "tenant_id",
          "deal_id",
          "type",
          "title",
          "description",
          "status",
          "completed_at",
          "operator_id",
          "assigned_to_operator_id",
          "created_at",
          "updated_at",
        )}
        ON CONFLICT (id) DO NOTHING
      `;
      totalIns += res.count ?? 0;
    }
    summary.op3_rdNotesInsertedFromCustomFields = totalIns;
  }

  // ── OP 4A: Re-espelhar `BRIEFING FINAL DA TRIAGEM` faltantes em cards vinculados ──
  const briefingMsgs = await sql`
    SELECT
      m.id,
      m.conversation_id,
      m.sent_at,
      m.meta_details->'industrialTriage'->>'kind' AS triage_kind,
      m.meta_details->'industrialTriage'->'snapshot'->>'dealId' AS snapshot_deal_id,
      m.meta_details->'industrialTriage'->'snapshot'->'humanReview'->>'operatorId' AS review_operator_id,
      m.meta_details->'industrialTriage'->'briefing'->>'text' AS briefing_text
    FROM messages m
    WHERE m.tenant_id = ${tenantId}
      AND m.is_internal_note = true
      AND m.id LIKE 'triage-note-%'
      AND m.meta_details->'industrialTriage'->'briefing'->>'text' IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM crm_deal_activities a
        WHERE a.tenant_id = m.tenant_id
          AND a.id = 'brief-' || m.id
      )
    ORDER BY m.sent_at ASC
  `;

  const candidateConvIds = Array.from(
    new Set(briefingMsgs.map((m) => m.conversation_id).filter(Boolean)),
  );
  const snapshotDealIds = Array.from(
    new Set(briefingMsgs.map((m) => m.snapshot_deal_id).filter(Boolean)),
  );

  const validDealSet = new Set();
  if (snapshotDealIds.length > 0) {
    const existingSnapDeals = await sql`
      SELECT id FROM crm_deals WHERE tenant_id = ${tenantId} AND id = ANY(${snapshotDealIds})
    `;
    for (const r of existingSnapDeals) validDealSet.add(r.id);
  }

  const validOperatorsRows = await sql`
    SELECT id FROM operators WHERE tenant_id = ${tenantId}
  `;
  const validOperatorSet = new Set(validOperatorsRows.map((r) => r.id));

  const convDealsMap = new Map();
  if (candidateConvIds.length > 0) {
    const links = await sql`
      SELECT cd.conversation_id, d.id AS deal_id, d.status, d.created_at, d.updated_at, cd.is_active
      FROM crm_conversation_deals cd
      INNER JOIN crm_deals d ON d.id = cd.deal_id AND d.tenant_id = cd.tenant_id
      WHERE cd.tenant_id = ${tenantId}
        AND cd.conversation_id = ANY(${candidateConvIds})
      ORDER BY cd.is_active DESC, d.updated_at DESC, d.created_at DESC
    `;
    for (const l of links) {
      if (!convDealsMap.has(l.conversation_id)) convDealsMap.set(l.conversation_id, []);
      convDealsMap.get(l.conversation_id).push(l);
    }
  }

  const op4aRows = [];
  for (const m of briefingMsgs) {
    const text = String(m.briefing_text || "").trim();
    if (!text) continue;
    let targetDealId = null;

    if (m.snapshot_deal_id && validDealSet.has(m.snapshot_deal_id)) {
      targetDealId = m.snapshot_deal_id;
    } else {
      const links = convDealsMap.get(m.conversation_id) || [];
      const sentMs = new Date(m.sent_at).getTime();
      const nearby = links.find((l) => {
        const createdMs = new Date(l.created_at).getTime();
        const updatedMs = new Date(l.updated_at).getTime();
        return (
          Math.abs(createdMs - sentMs) <= 48 * 3600_000 ||
          Math.abs(updatedMs - sentMs) <= 48 * 3600_000
        );
      });
      if (nearby) {
        targetDealId = nearby.deal_id;
      } else {
        const openActive = links.filter((l) => l.is_active && l.status === "open");
        if (openActive.length === 1) {
          targetDealId = openActive[0].deal_id;
        }
      }
    }

    if (!targetDealId) continue;
    const isHumanReview = m.triage_kind === "human_review";
    const safeReviewOpId =
      isHumanReview && m.review_operator_id && validOperatorSet.has(m.review_operator_id)
        ? m.review_operator_id
        : null;
    op4aRows.push({
      id: `brief-${m.id}`,
      tenant_id: tenantId,
      deal_id: targetDealId,
      conversation_id: m.conversation_id,
      type: "note",
      title: isHumanReview ? "Revisão humana da triagem" : "Briefing final da triagem",
      description: text,
      status: "completed",
      operator_id: safeReviewOpId,
      completed_at: m.sent_at,
      created_at: m.sent_at,
      updated_at: m.sent_at,
    });
  }
  summary.op4a_briefingNotesMissingOnDeal = op4aRows.length;
  if (applyMode && op4aRows.length > 0) {
    const BATCH = 300;
    let totalIns = 0;
    for (let i = 0; i < op4aRows.length; i += BATCH) {
      const slice = op4aRows.slice(i, i + BATCH);
      const res = await sql`
        INSERT INTO crm_deal_activities ${sql(
          slice,
          "id",
          "tenant_id",
          "deal_id",
          "conversation_id",
          "type",
          "title",
          "description",
          "status",
          "operator_id",
          "completed_at",
          "created_at",
          "updated_at",
        )}
        ON CONFLICT (id) DO NOTHING
      `;
      totalIns += res.count ?? 0;
    }
    summary.op4a_briefingNotesMirrored = totalIns;
  }

  // ── OP 4B: Re-espelhar notas `note-fappr-*` (`Resumo da Triagem — Fagner`) faltantes nos cards ──
  const fapprMsgs = await sql`
    SELECT m.id, m.conversation_id, m.content, m.sent_at
    FROM messages m
    WHERE m.tenant_id = ${tenantId}
      AND m.is_internal_note = true
      AND m.id LIKE 'note-fappr-%'
      AND NOT EXISTS (
        SELECT 1
        FROM crm_deal_activities a
        WHERE a.tenant_id = m.tenant_id
          AND a.id = 'chat-' || m.id
      )
    ORDER BY m.sent_at ASC
  `;

  const fapprConvIds = Array.from(new Set(fapprMsgs.map((m) => m.conversation_id).filter(Boolean)));
  const fapprLinksMap = new Map();
  if (fapprConvIds.length > 0) {
    const links = await sql`
      SELECT cd.conversation_id, d.id AS deal_id, d.status, d.created_at, d.updated_at, cd.is_active
      FROM crm_conversation_deals cd
      INNER JOIN crm_deals d ON d.id = cd.deal_id AND d.tenant_id = cd.tenant_id
      WHERE cd.tenant_id = ${tenantId}
        AND cd.conversation_id = ANY(${fapprConvIds})
      ORDER BY cd.is_active DESC, d.updated_at DESC, d.created_at DESC
    `;
    for (const l of links) {
      if (!fapprLinksMap.has(l.conversation_id)) fapprLinksMap.set(l.conversation_id, []);
      fapprLinksMap.get(l.conversation_id).push(l);
    }
  }

  const op4bRows = [];
  for (const m of fapprMsgs) {
    const text = String(m.content || "").trim();
    if (!text) continue;
    const links = fapprLinksMap.get(m.conversation_id) || [];
    const sentMs = new Date(m.sent_at).getTime();
    const target =
      links.find((l) => l.is_active && l.status === "open") ||
      links.find((l) => Math.abs(new Date(l.created_at).getTime() - sentMs) <= 48 * 3600_000) ||
      null;
    if (!target) continue;
    op4bRows.push({
      id: `chat-${m.id}`,
      tenant_id: tenantId,
      deal_id: target.deal_id,
      conversation_id: m.conversation_id,
      type: "note",
      title: `Resumo da Triagem — ${personaName}`,
      description: text,
      status: "completed",
      operator_id: null,
      completed_at: m.sent_at,
      created_at: m.sent_at,
      updated_at: m.sent_at,
    });
  }
  summary.op4b_approvalNotesMissingOnDeal = op4bRows.length;
  if (applyMode && op4bRows.length > 0) {
    const BATCH = 300;
    let totalIns = 0;
    for (let i = 0; i < op4bRows.length; i += BATCH) {
      const slice = op4bRows.slice(i, i + BATCH);
      const res = await sql`
        INSERT INTO crm_deal_activities ${sql(
          slice,
          "id",
          "tenant_id",
          "deal_id",
          "conversation_id",
          "type",
          "title",
          "description",
          "status",
          "operator_id",
          "completed_at",
          "created_at",
          "updated_at",
        )}
        ON CONFLICT (id) DO NOTHING
      `;
      totalIns += res.count ?? 0;
    }
    summary.op4b_approvalNotesMirrored = totalIns;
  }

  // ── OP 5: Corrigir eventos `ev-rd-merge-*` (`rd_webhook_dedup_sdr`) atribuídos a operador humano ──
  const [op5Count] = await sql`
    SELECT COUNT(*)::int AS cnt
    FROM crm_deal_events
    WHERE tenant_id = ${tenantId}
      AND (id LIKE 'ev-rd-merge-%' OR metadata->>'origin' = 'rd_webhook_dedup_sdr')
      AND (
        operator_id IS NOT NULL
        OR COALESCE(actor_name, '') <> 'RD Marketing'
        OR COALESCE(source_channel, '') <> 'webhook'
      )
  `;
  summary.op5_rdMergeEventsFixed = op5Count.cnt;
  if (applyMode && op5Count.cnt > 0) {
    const updated = await sql`
      UPDATE crm_deal_events
      SET
        operator_id = NULL,
        actor_type = 'system',
        source_channel = 'webhook',
        actor_name = 'RD Marketing',
        metadata = metadata || '{"actorType":"rd_marketing","actorName":"RD Marketing","sourceChannel":"webhook"}'::jsonb
      WHERE tenant_id = ${tenantId}
        AND (id LIKE 'ev-rd-merge-%' OR metadata->>'origin' = 'rd_webhook_dedup_sdr')
        AND (
          operator_id IS NOT NULL
          OR COALESCE(actor_name, '') <> 'RD Marketing'
          OR COALESCE(source_channel, '') <> 'webhook'
        )
    `;
    summary.op5_rdMergeEventsFixed = updated.count ?? op5Count.cnt;
  }

  // ── OP 6: Corrigir eventos humanos com operator_id válido mas actor_name/metadata.actorName = 'Sistema' ──
  const [op6Count] = await sql`
    SELECT COUNT(*)::int AS cnt
    FROM crm_deal_events e
    INNER JOIN operators o ON o.id = e.operator_id AND o.tenant_id = e.tenant_id
    WHERE e.tenant_id = ${tenantId}
      AND e.operator_id IS NOT NULL
      AND COALESCE(e.source_channel, '') NOT IN ('mcp', 'webhook', 'import')
      AND COALESCE(e.actor_type, 'human') = 'human'
      AND (
        e.actor_name IN ('Sistema', 'System')
        OR e.metadata->>'actorName' IN ('Sistema', 'System')
      )
  `;
  summary.op6_humanSistemaEventsFixed = op6Count.cnt;
  if (applyMode && op6Count.cnt > 0) {
    const updated = await sql`
      UPDATE crm_deal_events e
      SET
        actor_type = 'human',
        actor_name = o.name,
        metadata = jsonb_set(COALESCE(e.metadata, '{}'::jsonb), '{actorName}', to_jsonb(o.name::text), true)
      FROM operators o
      WHERE o.id = e.operator_id
        AND o.tenant_id = e.tenant_id
        AND e.tenant_id = ${tenantId}
        AND e.operator_id IS NOT NULL
        AND COALESCE(e.source_channel, '') NOT IN ('mcp', 'webhook', 'import')
        AND COALESCE(e.actor_type, 'human') = 'human'
        AND (
          e.actor_name IN ('Sistema', 'System')
          OR e.metadata->>'actorName' IN ('Sistema', 'System')
        )
    `;
    summary.op6_humanSistemaEventsFixed = updated.count ?? op6Count.cnt;
  }

  console.log("[backfill-crm-history] Resumo:", JSON.stringify(summary));
  return summary;
}

const isMain =
  process.argv[1] &&
  fileURLToPath(import.meta.url).toLowerCase() ===
    process.argv[1].replace(/\//g, "\\").toLowerCase();

if (isMain) {
  if (!process.env.DATABASE_URL && !process.env.DATABASE_PUBLIC_URL) {
    if (typeof process.loadEnvFile === "function") {
      try {
        if (existsSync(".env")) process.loadEnvFile(".env");
      } catch {}
    } else if (existsSync(".env")) {
      try {
        const envContent = readFileSync(".env", "utf8");
        for (const line of envContent.split("\n")) {
          const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
          if (match) {
            const key = match[1];
            let val = (match[2] || "").trim();
            if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
            if (!process.env[key]) process.env[key] = val;
          }
        }
      } catch {}
    }
  }

  const args = process.argv.slice(2);
  const applyMode = args.includes("--apply");
  const preferPublic = args.includes("--use-public-url");
  const tenantArg = args.find((a) => a.startsWith("--tenant="));
  const tenantId = tenantArg ? tenantArg.split("=")[1].trim() : "tecfag";

  const rawDbUrl =
    (preferPublic && process.env.DATABASE_PUBLIC_URL) ||
    (process.env.DATABASE_URL &&
    process.env.DATABASE_URL.includes(".railway.internal") &&
    process.env.DATABASE_PUBLIC_URL
      ? process.env.DATABASE_PUBLIC_URL
      : process.env.DATABASE_URL || process.env.DATABASE_PUBLIC_URL);
  if (!rawDbUrl) {
    console.error("DATABASE_URL / DATABASE_PUBLIC_URL não configurada.");
    process.exit(1);
  }

  const parsedDbUrl = new URL(rawDbUrl);
  console.log(
    `Target DB host: ${parsedDbUrl.hostname}:${parsedDbUrl.port || 5432}${parsedDbUrl.pathname}`,
  );

  const sql = postgres(rawDbUrl, { max: 2, prepare: false });
  runCrmHistoryAndAuthorshipBackfill(sql, { tenantId, applyMode })
    .catch((err) => {
      console.error("Erro fatal no backfill:", err);
      process.exitCode = 1;
    })
    .finally(() => sql.end());
}
