import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

// Carrega .env nativamente se existir no ambiente de execução
if (typeof process.loadEnvFile === "function") {
  try {
    if (existsSync(".env")) process.loadEnvFile(".env");
  } catch (e) {}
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
  } catch (e) {}
}

const migrations = [
  {
    name: "0008_mvp_idempotency_unique_and_recovery",
    url: new URL(
      "../src/db/migrations/0008_mvp_idempotency_unique_and_recovery.sql",
      import.meta.url,
    ),
  },
  {
    name: "0009_crm_core_foundation",
    url: new URL("../src/db/migrations/0009_crm_core_foundation.sql", import.meta.url),
  },
  {
    name: "0010_crm_products_proposals",
    url: new URL("../src/db/migrations/0010_crm_products_proposals.sql", import.meta.url),
  },
  {
    name: "0011_platform_access",
    url: new URL("../src/db/migrations/0011_platform_access.sql", import.meta.url),
  },
  {
    name: "bootstrap_platform_manager_existing_operator",
    url: new URL("./migrations/bootstrap-platform-manager-existing-operator.sql", import.meta.url),
  },
  {
    name: "0012_crm_deal_value_nullable",
    url: new URL("../src/db/migrations/0012_crm_deal_value_nullable.sql", import.meta.url),
  },
  {
    name: "0013_platform_access",
    url: new URL("../src/db/migrations/0013_platform_access.sql", import.meta.url),
  },
  {
    name: "0014_crm_migration_and_sync_policy",
    url: new URL("../src/db/migrations/0014_crm_migration_and_sync_policy.sql", import.meta.url),
  },
  {
    name: "0015_crm_extended_parity",
    url: new URL("../src/db/migrations/0015_crm_extended_parity.sql", import.meta.url),
  },
  {
    name: "0016_crm_stage_settings",
    url: new URL("../src/db/migrations/0016_crm_stage_settings.sql", import.meta.url),
  },
  {
    name: "0017_crm_custom_fields",
    url: new URL("../src/db/migrations/0017_crm_custom_fields.sql", import.meta.url),
  },
  {
    name: "0018_crm_catalogs",
    url: new URL("../src/db/migrations/0018_crm_catalogs.sql", import.meta.url),
  },
  {
    name: "0019_meta_message_tracking",
    url: new URL("../src/db/migrations/0019_meta_message_tracking.sql", import.meta.url),
  },
  {
    name: "0020_whatsapp_user_identity",
    url: new URL("../src/db/migrations/0020_whatsapp_user_identity.sql", import.meta.url),
  },
  {
    name: "0021_conversation_contact_unique",
    url: new URL("../src/db/migrations/0021_conversation_contact_unique.sql", import.meta.url),
  },
  {
    name: "0022_meta_message_templates",
    url: new URL("../src/db/migrations/0022_meta_message_templates.sql", import.meta.url),
  },
  {
    name: "0023_crm_action_history",
    url: new URL("../src/db/migrations/0023_crm_action_history.sql", import.meta.url),
  },
  {
    name: "0024_customer_identity_guards",
    url: new URL("../src/db/migrations/0024_customer_identity_guards.sql", import.meta.url),
  },
  {
    name: "0025_crm_catalog_standard_items_policy",
    url: new URL(
      "../src/db/migrations/0025_crm_catalog_standard_items_policy.sql",
      import.meta.url,
    ),
  },
  {
    name: "0026_crm_custom_fields_unique_and_stage_rules",
    url: new URL(
      "../src/db/migrations/0026_crm_custom_fields_unique_and_stage_rules.sql",
      import.meta.url,
    ),
  },
  {
    name: "0027_commercial_war_room_foundation",
    url: new URL("../src/db/migrations/0027_commercial_war_room_foundation.sql", import.meta.url),
  },
  {
    name: "0028_canonical_phone_ddi55_and_auto_link",
    url: new URL(
      "../src/db/migrations/0028_canonical_phone_ddi55_and_auto_link.sql",
      import.meta.url,
    ),
  },
  {
    name: "0029_commercial_directive_snapshot",
    url: new URL("../src/db/migrations/0029_commercial_directive_snapshot.sql", import.meta.url),
  },
  {
    name: "0030_commercial_loss_taxonomy",
    url: new URL("../src/db/migrations/0030_commercial_loss_taxonomy.sql", import.meta.url),
  },
  {
    name: "0031_commercial_consultant_rd_link",
    url: new URL("../src/db/migrations/0031_commercial_consultant_rd_link.sql", import.meta.url),
  },
  {
    name: "0032_commercial_pipeline_by_division",
    url: new URL("../src/db/migrations/0032_commercial_pipeline_by_division.sql", import.meta.url),
  },
  {
    name: "0034_performance_indexes",
    url: new URL("../src/db/migrations/0034_performance_indexes.sql", import.meta.url),
  },
  {
    name: "0035_rd_marketing",
    url: new URL("../src/db/migrations/0035_rd_marketing.sql", import.meta.url),
  },
  {
    name: "0036_durable_recovery",
    url: new URL("../src/db/migrations/0036_durable_recovery.sql", import.meta.url),
  },
  {
    name: "0037_rd_marketing_oauth",
    url: new URL("../src/db/migrations/0037_rd_marketing_oauth.sql", import.meta.url),
  },
  {
    name: "0038_rd_marketing_journey",
    url: new URL("../src/db/migrations/0038_rd_marketing_journey.sql", import.meta.url),
  },
  {
    name: "0039_rd_marketing_sync",
    url: new URL("../src/db/migrations/0039_rd_marketing_sync.sql", import.meta.url),
  },
  {
    name: "0040_knowledge_and_media_indexes",
    url: new URL("../src/db/migrations/0040_knowledge_and_media_indexes.sql", import.meta.url),
  },
  {
    name: "0041_rd_marketing_outbound_test",
    url: new URL("../src/db/migrations/0041_rd_marketing_outbound_test.sql", import.meta.url),
  },
  {
    name: "0042_meta_template_custom_groups",
    url: new URL("../src/db/migrations/0042_meta_template_custom_groups.sql", import.meta.url),
  },
  {
    name: "0043_contact_phone_mobile_identity",
    url: new URL("../src/db/migrations/0043_contact_phone_mobile_identity.sql", import.meta.url),
  },
  {
    name: "0044_rd_marketing_activity_events",
    url: new URL("../src/db/migrations/0044_rd_marketing_activity_events.sql", import.meta.url),
  },
  {
    name: "0045_conversation_deal_context",
    url: new URL("../src/db/migrations/0045_conversation_deal_context.sql", import.meta.url),
  },
  {
    name: "0046_attendance_events",
    url: new URL("../src/db/migrations/0046_attendance_events.sql", import.meta.url),
  },
  {
    name: "0047_whatsapp_multi_connection",
    url: new URL("../src/db/migrations/0047_whatsapp_multi_connection.sql", import.meta.url),
  },
  {
    name: "0048_whatsapp_connection_group_access",
    url: new URL("../src/db/migrations/0048_whatsapp_connection_group_access.sql", import.meta.url),
  },
  {
    name: "0049_operator_onboarding",
    url: new URL("../src/db/migrations/0049_operator_onboarding.sql", import.meta.url),
  },
  {
    name: "0050_attendance_event_actors",
    url: new URL("../src/db/migrations/0050_attendance_event_actors.sql", import.meta.url),
  },
  {
    name: "0051_operator_presence_and_password_reset",
    url: new URL(
      "../src/db/migrations/0051_operator_presence_and_password_reset.sql",
      import.meta.url,
    ),
  },
  {
    name: "0052_sector_copilot_config",
    url: new URL(
      "../src/db/migrations/0052_sector_copilot_config.sql",
      import.meta.url,
    ),
  },
  {
    name: "0053_shared_deal_activities",
    url: new URL(
      "../src/db/migrations/0053_shared_deal_activities.sql",
      import.meta.url,
    ),
  },
  {
    name: "0055_funnel_stage_governance",
    url: new URL(
      "../src/db/migrations/0055_funnel_stage_governance.sql",
      import.meta.url,
    ),
  },
  {
    name: "0054_international_phone_identity",
    url: new URL(
      "../src/db/migrations/0054_international_phone_identity.sql",
      import.meta.url,
    ),
  },
  {
    name: "0056_contact_multiple_phones",
    url: new URL(
      "../src/db/migrations/0056_contact_multiple_phones.sql",
      import.meta.url,
    ),
  },
  {
    name: "0057_crm_note_edit_history",
    url: new URL(
      "../src/db/migrations/0057_crm_note_edit_history.sql",
      import.meta.url,
    ),
  },
  {
    name: "0058_crm_deal_file_chunks",
    url: new URL(
      "../src/db/migrations/0058_crm_deal_file_chunks.sql",
      import.meta.url,
    ),
  },
  {
    name: "0059_crm_task_completion_note",
    url: new URL(
      "../src/db/migrations/0059_crm_task_completion_note.sql",
      import.meta.url,
    ),
  },
  {
    name: "0060_tasks_performance_optimization",
    url: new URL(
      "../src/db/migrations/0060_tasks_performance_optimization.sql",
      import.meta.url,
    ),
  },
  {
    name: "0061_paused_deal_conversation_context",
    url: new URL(
      "../src/db/migrations/0061_paused_deal_conversation_context.sql",
      import.meta.url,
    ),
  },
  {
    name: "0062_marketing_crm_attribution_and_sectors",
    url: new URL(
      "../src/db/migrations/0062_marketing_crm_attribution_and_sectors.sql",
      import.meta.url,
    ),
  },
  {
    name: "0063_rd_marketing_flow_token",
    url: new URL(
      "../src/db/migrations/0063_rd_marketing_flow_token.sql",
      import.meta.url,
    ),
  },
  {
    name: "0064_crm_note_pinning",
    url: new URL(
      "../src/db/migrations/0064_crm_note_pinning.sql",
      import.meta.url,
    ),
  },
  {
    name: "0066_crm_deal_closed_by_operator",
    url: new URL(
      "../src/db/migrations/0066_crm_deal_closed_by_operator.sql",
      import.meta.url,
    ),
  },
  {
    name: "0067_site_conversations_multi_session_index",
    url: new URL(
      "../src/db/migrations/0067_site_conversations_multi_session_index.sql",
      import.meta.url,
    ),
  },
  {
    name: "0068_mcp_audit_logs",
    url: new URL(
      "../src/db/migrations/0068_mcp_audit_logs.sql",
      import.meta.url,
    ),
  },
  {
    name: "0069_webhook_subscriptions_and_deliveries",
    url: new URL(
      "../src/db/migrations/0069_webhook_subscriptions_and_deliveries.sql",
      import.meta.url,
    ),
  },
  {
    name: "0070_audit_origin_tracking",
    url: new URL(
      "../src/db/migrations/0070_audit_origin_tracking.sql",
      import.meta.url,
    ),
  },
  {
    name: "0071_rd_marketing_scheduled_templates",
    url: new URL(
      "../src/db/migrations/0071_rd_marketing_scheduled_templates.sql",
      import.meta.url,
    ),
  },
  {
    name: "0072_supervisor_attention_flag",
    url: new URL(
      "../src/db/migrations/0072_supervisor_attention_flag.sql",
      import.meta.url,
    ),
  },
  {
    name: "0073_lc_messages_quoted_reply",
    url: new URL(
      "../src/db/migrations/0073_lc_messages_quoted_reply.sql",
      import.meta.url,
    ),
  },
  {
    name: "0075_media_files_object_storage",
    url: new URL(
      "../src/db/migrations/0075_media_files_object_storage.sql",
      import.meta.url,
    ),
  },
  {
    name: "0076_marketing_audit_attribution_and_cwr_classification",
    url: new URL(
      "../src/db/migrations/0076_marketing_audit_attribution_and_cwr_classification.sql",
      import.meta.url,
    ),
  },
  {
    name: "0077_unified_object_storage_columns",
    url: new URL(
      "../src/db/migrations/0077_unified_object_storage_columns.sql",
      import.meta.url,
    ),
  },
  {
    name: "0078_sector_managers_and_gestao_scope",
    url: new URL(
      "../src/db/migrations/0078_sector_managers_and_gestao_scope.sql",
      import.meta.url,
    ),
  },
  {
    name: "0079_sector_report_profile",
    url: new URL(
      "../src/db/migrations/0079_sector_report_profile.sql",
      import.meta.url,
    ),
  },
  {
    name: "0080_sector_pipelines",
    url: new URL(
      "../src/db/migrations/0080_sector_pipelines.sql",
      import.meta.url,
    ),
  },
  {
    name: "0081_conversation_alert_assessments",
    url: new URL(
      "../src/db/migrations/0081_conversation_alert_assessments.sql",
      import.meta.url,
    ),
  },
  {
    name: "0082_quality_nps_recurrences_missing_parts",
    url: new URL(
      "../src/db/migrations/0082_quality_nps_recurrences_missing_parts.sql",
      import.meta.url,
    ),
  },
  {
    name: "0083_service_pipeline_mode",
    url: new URL(
      "../src/db/migrations/0083_service_pipeline_mode.sql",
      import.meta.url,
    ),
  },
  {
    name: "0084_backfill_service_protocol_numbers",
    url: new URL(
      "../src/db/migrations/0084_backfill_service_protocol_numbers.sql",
      import.meta.url,
    ),
  },
];
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error("[platform migration] DATABASE_URL não configurada.");
  process.exitCode = 1;
} else {
  const sql = postgres(databaseUrl, { max: 1, prepare: false });

  try {
    // 1. Migrações estruturais DDL (tabelas, colunas, índices, constraints)
    await sql.begin(async (tx) => {
      // Serializa startups simultâneos para não executar a mesma migração duas vezes.
      await tx`SELECT pg_advisory_xact_lock(1650547787, 11)`;
      await tx`
        CREATE TABLE IF NOT EXISTS app_deploy_migrations (
          name text PRIMARY KEY,
          applied_at timestamp DEFAULT now() NOT NULL
        )
      `;

      for (const migration of migrations) {
        const applied = await tx`
          SELECT name FROM app_deploy_migrations WHERE name = ${migration.name}
        `;
        if (applied.length > 0) {
          console.log(`[platform migration] ${migration.name} já aplicada.`);
          continue;
        }

        const migrationSql = await readFile(fileURLToPath(migration.url), "utf8");
        await tx.unsafe(migrationSql);
        await tx`INSERT INTO app_deploy_migrations (name) VALUES (${migration.name})`;
        console.log(`[platform migration] ${migration.name} aplicada com sucesso.`);
      }
    });

    // 2. Reset Zero-Day operacional do tenant Tecfag (Negociações, Contatos, Empresas, Tarefas e Conversas)
    // Executa APENAS UMA VEZ por ambiente (controlado via app_deploy_migrations)
    const tecfagZeroDayResetName = "reset_tecfag_zero_day_2026_10_28";
    const [appliedZeroDayReset] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagZeroDayResetName}
    `;
    if (!appliedZeroDayReset) {
      console.log(`[platform migration] Iniciando execução única de ${tecfagZeroDayResetName}...`);
      const { runTenantReset } = await import("./reset-tenant-data.mjs");
      await runTenantReset(sql, "tecfag", { isDryRun: false });
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${tecfagZeroDayResetName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(`[platform migration] ${tecfagZeroDayResetName} concluída e registrada com sucesso.`);
    } else {
      console.log(`[platform migration] ${tecfagZeroDayResetName} já aplicada anteriormente.`);
    }

    // 3. Backfill único de carteira (wallet_operator_id) para contatos já capturados/transferidos
    const walletBackfillName = "backfill_wallet_operator_from_active_chats_2026_10_28";
    const [appliedWalletBackfill] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${walletBackfillName}
    `;
    if (!appliedWalletBackfill) {
      await sql.begin(async (tx) => {
        const res = await tx`
          UPDATE contacts c
          SET wallet_operator_id = sub.operator_id
          FROM (
            SELECT DISTINCT ON (contact_id, tenant_id) contact_id, tenant_id, operator_id
            FROM conversations
            WHERE operator_id IS NOT NULL AND queue_state = 'meus'
            ORDER BY contact_id, tenant_id, updated_at DESC
          ) sub
          WHERE c.id = sub.contact_id
            AND c.tenant_id = sub.tenant_id
            AND c.wallet_operator_id IS NULL
        `;
        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${walletBackfillName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(`[platform migration] ${walletBackfillName} aplicada (${res.count ?? 0} contatos vinculados à carteira).`);
      });
    }

    // 4. Carga automática de todos os produtos da loja VTEX (Nome, Descrição, Valor, SKU, Categoria) em crm_products (tenant tecfag)
    const vtexProductsSeedName = "seed_tecfag_vtex_crm_products_2026_10_29";
    const [appliedVtexProductsSeed] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${vtexProductsSeedName}
    `;
    if (!appliedVtexProductsSeed) {
      const seedUrl = new URL("./data/tecfag-vtex-products-seed.json", import.meta.url);
      const seedPath = fileURLToPath(seedUrl);
      if (existsSync(seedPath)) {
        const rawJson = await readFile(seedPath, "utf8");
        const parsed = JSON.parse(rawJson);
        const items = Array.isArray(parsed?.products) ? parsed.products : [];
        if (items.length > 0) {
          await sql.begin(async (tx) => {
            const now = new Date();
            const BATCH = 200;
            for (let i = 0; i < items.length; i += BATCH) {
              const slice = items.slice(i, i + BATCH).map((p) => ({
                id: String(p.id),
                tenant_id: "tecfag",
                name: String(p.name || "").trim(),
                sku: p.sku ? String(p.sku).trim() : null,
                description: p.description ? String(p.description).trim() : null,
                unit_price: String(p.unitPrice || "0.00"),
                unit: String(p.unit || "UN"),
                category: p.category ? String(p.category).trim() : null,
                custom_fields: {},
                is_active: p.isActive !== false,
                created_at: now,
                updated_at: now,
              }));
              await tx`
                INSERT INTO crm_products ${tx(
                  slice,
                  "id",
                  "tenant_id",
                  "name",
                  "sku",
                  "description",
                  "unit_price",
                  "unit",
                  "category",
                  "custom_fields",
                  "is_active",
                  "created_at",
                  "updated_at",
                )}
                ON CONFLICT (id) DO UPDATE SET
                  name = EXCLUDED.name,
                  sku = COALESCE(EXCLUDED.sku, crm_products.sku),
                  description = COALESCE(EXCLUDED.description, crm_products.description),
                  unit_price = EXCLUDED.unit_price,
                  category = COALESCE(EXCLUDED.category, crm_products.category),
                  updated_at = NOW()
              `;
            }
            await tx`
              INSERT INTO app_deploy_migrations (name)
              VALUES (${vtexProductsSeedName})
              ON CONFLICT (name) DO NOTHING
            `;
          });
          console.log(`[platform migration] ${vtexProductsSeedName} aplicada (${items.length} produtos VTEX carregados em crm_products).`);
        }
      } else {
        console.warn(`[platform migration] Arquivo ${seedPath} não encontrado para ${vtexProductsSeedName}.`);
      }
    } else {
      console.log(`[platform migration] ${vtexProductsSeedName} já aplicada anteriormente.`);
    }

    // 5. Carga de Homologação Tecfag (Evelyn Silveira e Beatriz Ribeiro — Negociações, Empresas, Contatos e Tarefas)
    const evelynBeatrizHomologationName = "seed_tecfag_homologation_evelyn_beatriz_2026_11_04_v1";
    const [appliedEvelynBeatrizHomologation] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${evelynBeatrizHomologationName}
    `;
    if (!appliedEvelynBeatrizHomologation) {
      console.log(`[platform migration] Iniciando execução única de ${evelynBeatrizHomologationName}...`);
      const { runEvelynBeatrizHomologationImport } = await import(
        "./import-homologation-evelyn-beatriz.mjs"
      );
      const summary = await runEvelynBeatrizHomologationImport(sql);
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${evelynBeatrizHomologationName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(
        `[platform migration] ${evelynBeatrizHomologationName} concluída com sucesso:`,
        summary,
      );
    } else {
      console.log(`[platform migration] ${evelynBeatrizHomologationName} já aplicada anteriormente.`);
    }

    // 6. Pareamento (Match) de E-mail nos Contatos e Fonte/Campanha nas Negociações do tenant Tecfag (06/11/2026)
    const tecfagSdrBackfillName = "backfill_tecfag_sdr_emails_sources_campaigns_2026_11_06_v1";
    const [appliedTecfagSdrBackfill] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagSdrBackfillName}
    `;
    if (!appliedTecfagSdrBackfill) {
      console.log(`[platform migration] Iniciando execução única de ${tecfagSdrBackfillName}...`);
      const { runTecfagSdrEmailsSourcesCampaignsBackfill } = await import(
        "./backfill-tecfag-sdr-emails-sources-campaigns.mjs"
      );
      const summary = await runTecfagSdrEmailsSourcesCampaignsBackfill(sql);
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${tecfagSdrBackfillName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(
        `[platform migration] ${tecfagSdrBackfillName} concluída com sucesso:`,
        summary,
      );
    } else {
      console.log(`[platform migration] ${tecfagSdrBackfillName} já aplicada anteriormente.`);
    }

    // 7. Migração Completa RD Station CRM -> Tecfag Chat (21.323 Negociações incluindo FUNIL SDR e FUNIL CWR, 6.877 Empresas, 18.315 Contatos, 3.090 Tarefas e 6.100 Notas — 10/11/2026)
    const tecfagFullRdCrmMigrationName = "seed_tecfag_full_rd_crm_migration_2026_11_10_v2";
    const [appliedTecfagFullRdCrm] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagFullRdCrmMigrationName}
    `;
    if (!appliedTecfagFullRdCrm) {
      console.log(`[platform migration] Iniciando execução única de ${tecfagFullRdCrmMigrationName}...`);
      const { runTecfagFullRdCrmMigration } = await import(
        "./import-tecfag-full-rd-crm.mjs"
      );
      const summary = await runTecfagFullRdCrmMigration(sql);
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${tecfagFullRdCrmMigrationName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(
        `[platform migration] ${tecfagFullRdCrmMigrationName} concluída com sucesso:`,
        summary,
      );
    } else {
      console.log(`[platform migration] ${tecfagFullRdCrmMigrationName} já aplicada anteriormente.`);
    }

    // 8. Migração Fragmentada Setor & Funil de Peças RD Station CRM -> Tecfag Chat (Keicy Cardoso & Guilherme Bertola: 4.610 Negociações, 2.447 Empresas, 2.772 Contatos, 3.864 Tarefas e 2.354 Notas — 12/11/2026)
    const tecfagPecasRdCrmMigrationName = "seed_tecfag_pecas_rd_crm_migration_2026_11_12_v1";
    const [appliedTecfagPecasRdCrm] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagPecasRdCrmMigrationName}
    `;
    if (!appliedTecfagPecasRdCrm) {
      console.log(`[platform migration] Iniciando execução única de ${tecfagPecasRdCrmMigrationName}...`);
      const { runTecfagPecasRdCrmMigration } = await import(
        "./import-tecfag-pecas-rd-crm.mjs"
      );
      const summary = await runTecfagPecasRdCrmMigration(sql);
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${tecfagPecasRdCrmMigrationName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(
        `[platform migration] ${tecfagPecasRdCrmMigrationName} concluída com sucesso:`,
        summary,
      );
    } else {
      console.log(`[platform migration] ${tecfagPecasRdCrmMigrationName} já aplicada anteriormente.`);
    }

    // 9. Migração Fragmentada Setor & Funil de Suporte Técnico RD Station CRM -> Tecfag Chat (Raiane Aguiar, Maria Vitoria, Matheus Henrique, Lucimara Dal Mora & Melissa Bueno + Delta 13:29: 6.411 Negociações, 2.079 Empresas, 3.983 Contatos, 1.500 Tarefas e 1.567 Notas — 13/11/2026)
    const tecfagSuporteRdCrmMigrationName = "seed_tecfag_suporte_rd_crm_migration_2026_11_13_v2";
    const [appliedTecfagSuporteRdCrm] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagSuporteRdCrmMigrationName}
    `;
    if (!appliedTecfagSuporteRdCrm) {
      console.log(`[platform migration] Iniciando execução única de ${tecfagSuporteRdCrmMigrationName}...`);
      const { runTecfagSuporteRdCrmMigration } = await import(
        "./import-tecfag-suporte-rd-crm.mjs"
      );
      const summary = await runTecfagSuporteRdCrmMigration(sql);
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${tecfagSuporteRdCrmMigrationName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(
        `[platform migration] ${tecfagSuporteRdCrmMigrationName} concluída com sucesso:`,
        summary,
      );
    } else {
      console.log(`[platform migration] ${tecfagSuporteRdCrmMigrationName} já aplicada anteriormente.`);
    }

    // 10. Reatribuição integral de Déborah Rayane (vendas15@tecfag.com.br / op-1791377124750) -> Deborah Alves (ouvidoria@tecfag.com.br / op-1794601994898) + exclusão limpa do operador legado (16/11/2026)
    const deborahAlvesReassignName =
      "reassign_tecfag_deborah_alves_ouvidoria_2026_11_16_v1";
    const [appliedDeborahAlvesReassign] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${deborahAlvesReassignName}
    `;
    if (!appliedDeborahAlvesReassign) {
      console.log(
        `[platform migration] Iniciando execução única de ${deborahAlvesReassignName}...`,
      );
      const { runReassignDeborahAlvesOperator } = await import(
        "./reassign-deborah-alves-operator.mjs"
      );
      const summary = await runReassignDeborahAlvesOperator(sql);
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${deborahAlvesReassignName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(
        `[platform migration] ${deborahAlvesReassignName} concluída com sucesso:`,
        summary,
      );
    } else {
      console.log(
        `[platform migration] ${deborahAlvesReassignName} já aplicada anteriormente.`,
      );
    }

    // 10b. Saneamento único do conflito restrictToOwnChats=true + canViewAllChats=true no grupo Assistência Técnica (group-1791375897099) da Tecfag (16/11/2026)
    const fixAssistenciaChatVisibilityName =
      "fix_tecfag_assistencia_tecnica_chat_visibility_2026_11_16_v1";
    const [appliedAssistenciaChatVisibility] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${fixAssistenciaChatVisibilityName}
    `;
    if (!appliedAssistenciaChatVisibility) {
      await sql.begin(async (tx) => {
        await tx`
          ALTER TABLE access_groups
          ADD COLUMN IF NOT EXISTS permissions jsonb DEFAULT '{}'::jsonb NOT NULL
        `;
        const updatedGroups = await tx`
          UPDATE access_groups
          SET permissions = jsonb_set(permissions, '{chat,restrictToOwnChats}', 'false'::jsonb, true)
          WHERE tenant_id = 'tecfag'
            AND id = 'group-1791375897099'
            AND permissions IS NOT NULL
            AND (permissions -> 'chat' ->> 'canViewAllChats') = 'true'
            AND (permissions -> 'chat' ->> 'restrictToOwnChats') = 'true'
          RETURNING id, name
        `;
        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${fixAssistenciaChatVisibilityName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${fixAssistenciaChatVisibilityName} concluída (${updatedGroups.length} grupo(s) atualizado(s)).`,
        );
      });
    } else {
      console.log(
        `[platform migration] ${fixAssistenciaChatVisibilityName} já aplicada anteriormente.`,
      );
    }

    // 10c. Backfill único das dimensões de Marketing × CRM (Setor de origem/atual, arquivo histórico RD vs. funil de testes, entry_channel, won_at/lost_at — 16/11/2026)
    const marketingCrmBackfillName =
      "backfill_marketing_crm_dimensions_2026_11_16_v1";
    const [appliedMarketingCrmBackfill] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${marketingCrmBackfillName}
    `;
    if (!appliedMarketingCrmBackfill) {
      console.log(
        `[platform migration] Iniciando execução única de ${marketingCrmBackfillName}...`,
      );
      const { runMarketingCrmDimensionsBackfill } = await import(
        "./backfill-marketing-crm-dimensions.mjs"
      );
      const summary = await runMarketingCrmDimensionsBackfill(sql);
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${marketingCrmBackfillName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(
        `[platform migration] ${marketingCrmBackfillName} concluída com sucesso:`,
        summary,
      );
    } else {
      console.log(
        `[platform migration] ${marketingCrmBackfillName} já aplicada anteriormente.`,
      );
    }

    // 10d. Saneamento único de fontes brutas em cards não-legados (ex.: "(direct)", "tecfagpersonnalite.com.br", "google-shopping", "Google" — 19/11/2026)
    const normalizeRdDealSourcesName =
      "normalize_rd_deal_sources_2026_11_19_v1";
    const [appliedNormalizeRdDealSources] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${normalizeRdDealSourcesName}
    `;
    if (!appliedNormalizeRdDealSources) {
      console.log(
        `[platform migration] Iniciando execução única de ${normalizeRdDealSourcesName}...`,
      );
      const { runNormalizeRdDealSourcesBackfill } = await import(
        "./normalize-rd-deal-sources.mjs"
      );
      const summary = await runNormalizeRdDealSourcesBackfill(sql);
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${normalizeRdDealSourcesName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(
        `[platform migration] ${normalizeRdDealSourcesName} concluída com sucesso:`,
        summary,
      );
    } else {
      console.log(
        `[platform migration] ${normalizeRdDealSourcesName} já aplicada anteriormente.`,
      );
    }

    // 10e. Migração completa e sem duplicação do FUNIL SDR (RD Station CRM — exportação 19/11/2026, 3.816 negociações únicas)
    const tecfagSdrRdImportName = "import_tecfag_sdr_rd_crm_2026_11_19_v1";
    const [appliedTecfagSdrRdImport] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagSdrRdImportName}
    `;
    if (!appliedTecfagSdrRdImport) {
      console.log(
        `[platform migration] Iniciando execução única de ${tecfagSdrRdImportName}...`,
      );
      const { runTecfagSdrRdCrmMigration } = await import(
        "./import-tecfag-sdr-rd-crm.mjs"
      );
      const summary = await runTecfagSdrRdCrmMigration(sql);
      await sql`
        INSERT INTO app_deploy_migrations (name)
        VALUES (${tecfagSdrRdImportName})
        ON CONFLICT (name) DO NOTHING
      `;
      console.log(
        `[platform migration] ${tecfagSdrRdImportName} concluída com sucesso:`,
        summary,
      );
    } else {
      console.log(
        `[platform migration] ${tecfagSdrRdImportName} já aplicada anteriormente.`,
      );
    }

    // 10f. Bootstrap Piloto Black November (22/11/2026): 4 campos personalizados CRM + bindings automáticos + exclusão dos 10 templates obsoletos na Meta
    const blackNovemberPilotName = "black_november_pilot_fields_bindings_cleanup_2026_11_22_v1";
    const [appliedBlackNovemberPilot] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${blackNovemberPilotName}
    `;
    if (!appliedBlackNovemberPilot) {
      console.log(
        `[platform migration] Iniciando execução única de ${blackNovemberPilotName}...`,
      );
      try {
        const { runBlackNovemberPilotBootstrap } = await import(
          "./black-november-pilot-bootstrap.mjs"
        );
        const summary = await runBlackNovemberPilotBootstrap(sql, "tecfag");
        await sql`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${blackNovemberPilotName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${blackNovemberPilotName} concluída com sucesso:`,
          JSON.stringify(summary),
        );
      } catch (blackErr) {
        console.warn(
          `[platform migration] Aviso ao executar ${blackNovemberPilotName}:`,
          blackErr?.message || blackErr,
        );
      }
    } else {
      console.log(
        `[platform migration] ${blackNovemberPilotName} já aplicada anteriormente.`,
      );
    }

    // 10g. Higienização Tecfag (24/11/2026): reatribuir atendimento do Pedro (Gustavo -> Jhordan) e limpar contas-balde sem CNPJ + contaminação cruzada de deals
    const tecfagGenericAccountCleanupName =
      "tecfag_cleanup_generic_accounts_and_pedro_2026_11_24_v1";
    const [appliedTecfagGenericAccountCleanup] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagGenericAccountCleanupName}
    `;
    if (!appliedTecfagGenericAccountCleanup) {
      console.log(
        `[platform migration] Iniciando execução única de ${tecfagGenericAccountCleanupName}...`,
      );
      try {
        const { runTecfagGenericAccountsAndPedroCleanup } = await import(
          "./cleanup-tecfag-generic-accounts-and-pedro.mjs"
        );
        const summary = await runTecfagGenericAccountsAndPedroCleanup(sql, "tecfag");
        await sql`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${tecfagGenericAccountCleanupName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${tecfagGenericAccountCleanupName} concluída com sucesso:`,
          JSON.stringify(summary),
        );
      } catch (cleanupErr) {
        console.warn(
          `[platform migration] Aviso ao executar ${tecfagGenericAccountCleanupName}:`,
          cleanupErr?.message || cleanupErr,
        );
      }
    } else {
      console.log(
        `[platform migration] ${tecfagGenericAccountCleanupName} já aplicada anteriormente.`,
      );
    }

    // 10h. Inativação única dos 29 campos legados RD (Negociação) na Tecfag, mantendo os 6 principais + 4 da Black November ativos (25/11/2026)
    const inactivateLegacyDealFieldsName =
      "inactivate_tecfag_legacy_deal_custom_fields_2026_11_25_v1";
    const [appliedInactivateLegacyDealFields] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${inactivateLegacyDealFieldsName}
    `;
    if (!appliedInactivateLegacyDealFields) {
      console.log(
        `[platform migration] Iniciando execução única de ${inactivateLegacyDealFieldsName}...`,
      );
      try {
        const { runInactivateTecfagLegacyDealFields } = await import(
          "./inactivate-tecfag-legacy-deal-fields.mjs"
        );
        const summary = await sql.begin(async (tx) => {
          const res = await runInactivateTecfagLegacyDealFields(tx, "tecfag");
          await tx`
            INSERT INTO app_deploy_migrations (name)
            VALUES (${inactivateLegacyDealFieldsName})
            ON CONFLICT (name) DO NOTHING
          `;
          return res;
        });
        console.log(
          `[platform migration] ${inactivateLegacyDealFieldsName} concluída com sucesso:`,
          JSON.stringify(summary),
        );
      } catch (inactErr) {
        console.warn(
          `[platform migration] Aviso ao executar ${inactivateLegacyDealFieldsName}:`,
          inactErr?.message || inactErr,
        );
      }
    } else {
      console.log(
        `[platform migration] ${inactivateLegacyDealFieldsName} já aplicada anteriormente.`,
      );
    }

    // 10i. Backfill único de atribuição (Fonte, Campanha e UTMs) de cards do Fagner Site na Tecfag (27/11/2026)
    // Recupera UTM/ClickID/Referrer reais da jornada (`lc_pageviews` / `lc_visitors`) -> ex.: Social | linktree,
    // normaliza campanha para "Fagner | Vtex" e fallback direto para "Tráfego Direto" (preservando edições humanas).
    const tecfagSiteAttributionBackfillName =
      "tecfag_site_deal_attribution_backfill_2026_11_27_v1";
    const [appliedTecfagSiteAttributionBackfill] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagSiteAttributionBackfillName}
    `;
    if (!appliedTecfagSiteAttributionBackfill) {
      console.log(
        `[platform migration] Iniciando execução única de ${tecfagSiteAttributionBackfillName}...`,
      );
      try {
        const { runSiteDealAttributionBackfill } = await import(
          "./backfill-site-deal-attribution.mjs"
        );
        const summary = await sql.begin(async (tx) => {
          const res = await runSiteDealAttributionBackfill(tx, "tecfag");
          await tx`
            INSERT INTO app_deploy_migrations (name)
            VALUES (${tecfagSiteAttributionBackfillName})
            ON CONFLICT (name) DO NOTHING
          `;
          return res;
        });
        console.log(
          `[platform migration] ${tecfagSiteAttributionBackfillName} concluída com sucesso:`,
          JSON.stringify(summary),
        );
      } catch (siteAttrErr) {
        console.warn(
          `[platform migration] Aviso ao executar ${tecfagSiteAttributionBackfillName}:`,
          siteAttrErr?.message || siteAttrErr,
        );
      }
    } else {
      console.log(
        `[platform migration] ${tecfagSiteAttributionBackfillName} já aplicada anteriormente.`,
      );
    }

    // 10j. Coluna de avisos/wizards confirmados por operador + ajuste único do grupo Vendedor da Tecfag
    // para visualizar exclusivamente Meus e Fila no Chat (sem aba Todos/Bot/Fim), preservando histórico próprio
    // finalizado no CRM/Contatos e deixando o tenant 'valem' 100% intocado (30/11/2026)
    await sql`
      ALTER TABLE operators
      ADD COLUMN IF NOT EXISTS seen_feature_announcements jsonb NOT NULL DEFAULT '{}'::jsonb
    `;

    const tecfagVendedorChatQueuesName =
      "configure_tecfag_vendedor_chat_queues_2026_11_30_v1";
    const [appliedTecfagVendedorChatQueues] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagVendedorChatQueuesName}
    `;
    if (!appliedTecfagVendedorChatQueues) {
      await sql.begin(async (tx) => {
        await tx`
          ALTER TABLE access_groups
          ADD COLUMN IF NOT EXISTS permissions jsonb DEFAULT '{}'::jsonb NOT NULL
        `;
        const patchChat = {
          restrictToOwnChats: true,
          canViewAllChats: false,
          canOverrideChat: false,
          canViewQueueAll: false,
          canViewQueueMine: true,
          canViewQueueWaiting: true,
          canViewQueueBot: false,
          canViewQueueClosed: false,
          canReadOwnClosedHistory: true,
        };
        const updatedGroups = await tx`
          UPDATE access_groups
          SET
            can_view_all_chats = false,
            can_override_chat = false,
            permissions = jsonb_set(
              COALESCE(permissions, '{}'::jsonb),
              '{chat}',
              COALESCE(permissions -> 'chat', '{}'::jsonb) || ${tx.json(patchChat)},
              true
            )
          WHERE tenant_id = 'tecfag'
            AND LOWER(TRIM(name)) LIKE 'vendedor%'
          RETURNING id, name
        `;
        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${tecfagVendedorChatQueuesName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${tecfagVendedorChatQueuesName} concluída (${updatedGroups.length} grupo(s) atualizado(s)).`,
        );
      });
    } else {
      console.log(
        `[platform migration] ${tecfagVendedorChatQueuesName} já aplicada anteriormente.`,
      );
    }

    // 10k. Ajuste único idempotente dos destinos CRM padrão em Fluxos para o tenant 'tecfag':
    // - Máquinas e Personnalité -> FUNIL CWR / ATENDER
    // - Setor extra Projetos -> FUNIL PROJETOS / ABORDAGEM
    // Preserva os demais destinos (Peças, Financeiro, Suporte Técnico, Pós-Venda, Revisão),
    // nunca sobrescreve ajustes manuais futuros e deixa o tenant 'valem' 100% intocado (30/11/2026).
    const tecfagFluxosCwrDestinationsName =
      "configure_tecfag_fluxos_crm_destinations_cwr_2026_11_30_v1";
    const [appliedTecfagFluxosCwrDestinations] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagFluxosCwrDestinationsName}
    `;
    if (!appliedTecfagFluxosCwrDestinations) {
      await sql.begin(async (tx) => {
        await tx`
          SELECT pg_advisory_xact_lock(hashtext('tecfag'), hashtext('industrial-settings-v1'))
        `;
        const normalizeText = (value) =>
          String(value || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .trim();

        const [settingsRows, pipelineRows, stageRows, sectorRows] = await Promise.all([
          tx`
            SELECT id, config
            FROM agent_configs
            WHERE tenant_id = 'tecfag' AND agent_type = 'industrial_triage'
            LIMIT 1
          `,
          tx`
            SELECT id, name
            FROM crm_pipelines
            WHERE tenant_id = 'tecfag'
            ORDER BY order_index ASC
          `,
          tx`
            SELECT id, name, pipeline_id, is_win_stage, is_loss_stage
            FROM crm_stages
            WHERE tenant_id = 'tecfag'
            ORDER BY order_index ASC
          `,
          tx`
            SELECT id, name
            FROM sectors
            WHERE tenant_id = 'tecfag'
            ORDER BY name ASC
          `,
        ]);

        const row = settingsRows[0];
        const openStages = stageRows.filter((st) => !st.is_win_stage && !st.is_loss_stage);
        const cwrPipeline =
          pipelineRows.find((p) => normalizeText(p.name) === "funil cwr") ||
          pipelineRows.find((p) => normalizeText(p.name).includes("cwr")) ||
          null;
        const atenderStage = cwrPipeline
          ? openStages.find(
              (st) => st.pipeline_id === cwrPipeline.id && normalizeText(st.name) === "atender",
            ) ||
            openStages.find(
              (st) =>
                st.pipeline_id === cwrPipeline.id && normalizeText(st.name).includes("atender"),
            ) ||
            null
          : null;

        const projetosSector =
          sectorRows.find((s) => normalizeText(s.name).includes("projeto")) || null;
        const projetosPipeline =
          pipelineRows.find((p) => normalizeText(p.name) === "funil projetos") ||
          pipelineRows.find((p) => normalizeText(p.name).includes("projeto")) ||
          null;
        const abordagemStage = projetosPipeline
          ? openStages.find(
              (st) =>
                st.pipeline_id === projetosPipeline.id && normalizeText(st.name) === "abordagem",
            ) ||
            openStages.find(
              (st) =>
                st.pipeline_id === projetosPipeline.id &&
                normalizeText(st.name).includes("abordagem"),
            ) ||
            null
          : null;

        let updatedSummary = "nenhuma configuração industrial_triage encontrada";
        if (
          row &&
          row.config &&
          typeof row.config === "object" &&
          row.config.settings &&
          typeof row.config.settings === "object"
        ) {
          const currentConfig = row.config;
          const currentSettings = currentConfig.settings;
          const nextDestinations = {
            ...(currentSettings.destinations && typeof currentSettings.destinations === "object"
              ? currentSettings.destinations
              : {}),
          };
          const changedKeys = [];

          if (cwrPipeline && atenderStage) {
            const maquinasSectorId =
              nextDestinations.MAQUINAS?.sectorId ||
              sectorRows.find((s) => normalizeText(s.name).includes("maquina"))?.id ||
              null;
            if (maquinasSectorId) {
              nextDestinations.MAQUINAS = {
                sectorId: maquinasSectorId,
                pipelineId: cwrPipeline.id,
                stageId: atenderStage.id,
              };
              changedKeys.push(`MAQUINAS->${cwrPipeline.name}/${atenderStage.name}`);
            }

            const personnaliteSectorId =
              nextDestinations.PERSONNALITE?.sectorId ||
              sectorRows.find(
                (s) =>
                  normalizeText(s.name).includes("personnalite") ||
                  normalizeText(s.name).includes("personalite"),
              )?.id ||
              null;
            if (personnaliteSectorId) {
              nextDestinations.PERSONNALITE = {
                sectorId: personnaliteSectorId,
                pipelineId: cwrPipeline.id,
                stageId: atenderStage.id,
              };
              changedKeys.push(`PERSONNALITE->${cwrPipeline.name}/${atenderStage.name}`);
            }
          }

          const nextSectorDestinations = {
            ...(currentSettings.sectorDestinations &&
            typeof currentSettings.sectorDestinations === "object"
              ? currentSettings.sectorDestinations
              : {}),
          };
          if (projetosSector && projetosPipeline && abordagemStage) {
            nextSectorDestinations[projetosSector.id] = {
              pipelineId: projetosPipeline.id,
              stageId: abordagemStage.id,
            };
            changedKeys.push(
              `sector[${projetosSector.name}]->${projetosPipeline.name}/${abordagemStage.name}`,
            );
          }

          if (changedKeys.length > 0) {
            const nextSettings = {
              ...currentSettings,
              destinations: nextDestinations,
              ...(Object.keys(nextSectorDestinations).length > 0
                ? { sectorDestinations: nextSectorDestinations }
                : {}),
            };
            const nextRevision = Math.max(1, Number(currentConfig.revision || 0) + 1);
            const nextConfig = {
              ...currentConfig,
              settings: nextSettings,
              revision: nextRevision,
              updatedBy: `migration:${tecfagFluxosCwrDestinationsName}`,
            };
            await tx`
              UPDATE agent_configs
              SET config = ${tx.json(nextConfig)}, updated_at = NOW()
              WHERE id = ${row.id} AND tenant_id = 'tecfag'
            `;
            updatedSummary = `${changedKeys.join(", ")} (rev ${nextRevision})`;
          } else {
            updatedSummary = "nenhum funil/etapa alvo encontrado no banco";
          }
        }

        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${tecfagFluxosCwrDestinationsName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${tecfagFluxosCwrDestinationsName} concluída (${updatedSummary}).`,
        );
      });
    } else {
      console.log(
        `[platform migration] ${tecfagFluxosCwrDestinationsName} já aplicada anteriormente.`,
      );
    }

    // 10l. Migração idempotente única (02/12/2026):
    //   1) Limpa campos comerciais CWR (`SEMI - PERSONNALITÉ` e `MÁQUINA DE INTERESSE`) em cards da `tecfag`
    //      que hoje estão em funis NÃO-comerciais (Peças, Suporte Técnico, Financeiro, Externo, Teste)
    //      e remove agendamentos pendentes de reavaliação desses cards (preservando `valem` 100% intocada).
    //   2) Reagenda automaticamente cards comerciais destravados cuja última auditoria CWR citou o
    //      setor do responsável ("setor do owner") para reclassificação limpa usando conversa/áudios/produtos.
    const tecfagCleanNonCommercialCwrName =
      "cleanup_tecfag_non_commercial_cwr_fields_2026_12_02_v1";
    const alreadyCleanedNonCommercialCwr = await sql`
      SELECT 1 FROM app_deploy_migrations WHERE name = ${tecfagCleanNonCommercialCwrName} LIMIT 1
    `;
    if (alreadyCleanedNonCommercialCwr.length === 0) {
      await sql.begin(async (tx) => {
        const isCommercialPipelineNameSql = (rawName) => {
          const n = String(rawName || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, " ")
            .trim();
          if (!n) return false;
          if (
            n.includes("teste") ||
            n.includes("arquivo") ||
            n.includes("historico") ||
            n.includes("peca") ||
            n.includes("suporte") ||
            n.includes("assistencia") ||
            n.includes("pos venda") ||
            n.includes("posvenda") ||
            n.includes("financeiro") ||
            n.includes("externo")
          ) {
            return false;
          }
          return (
            n.includes("cwr") ||
            n.includes("war room") ||
            n.includes("maquina") ||
            n.includes("personnalit") ||
            n.includes("personalit") ||
            n.includes("projeto") ||
            n.includes("sdr")
          );
        };

        const [mktRows, pipeRows, fieldRows] = await Promise.all([
          tx`
            SELECT semi_personnalite_field_id, machine_interest_field_id
            FROM marketing_audit_settings
            WHERE tenant_id = 'tecfag'
            LIMIT 1
          `.catch(() => []),
          tx`
            SELECT id, name
            FROM crm_pipelines
            WHERE tenant_id = 'tecfag'
          `.catch(() => []),
          tx`
            SELECT id, name
            FROM crm_custom_field_definitions
            WHERE tenant_id = 'tecfag' AND entity_type = 'deal'
          `.catch(() => []),
        ]);

        const keysToStrip = new Set([
          "SEMI - PERSONNALITÉ",
          "SEMI - PERSONALITÉ",
          "SEMI - PERSONNALITE",
          "MÁQUINA DE INTERESSE",
          "MAQUINA DE INTERESSE",
        ]);
        if (mktRows[0]?.semi_personnalite_field_id) {
          keysToStrip.add(String(mktRows[0].semi_personnalite_field_id));
        }
        if (mktRows[0]?.machine_interest_field_id) {
          keysToStrip.add(String(mktRows[0].machine_interest_field_id));
        }
        for (const f of fieldRows) {
          const fn = String(f.name || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase();
          if (
            (fn.includes("semi") && fn.includes("personnalit")) ||
            (fn.includes("semi") && fn.includes("personalit")) ||
            (fn.includes("maquina") && fn.includes("interesse"))
          ) {
            keysToStrip.add(String(f.id));
            keysToStrip.add(String(f.name));
          }
        }

        const nonCommercialPipeIds = pipeRows
          .filter((p) => !isCommercialPipelineNameSql(p.name))
          .map((p) => String(p.id));
        const commercialPipeIds = pipeRows
          .filter((p) => isCommercialPipelineNameSql(p.name))
          .map((p) => String(p.id));

        let cleanedDealsCount = 0;
        let clearedStatesCount = 0;
        let requeuedOwnerBiasCount = 0;

        if (nonCommercialPipeIds.length > 0 && keysToStrip.size > 0) {
          const keysArr = Array.from(keysToStrip);
          const updatedDeals = await tx`
            UPDATE crm_deals
            SET custom_fields = custom_fields - ${sql.array(keysArr)}::text[]
            WHERE tenant_id = 'tecfag'
              AND pipeline_id = ANY(${sql.array(nonCommercialPipeIds)}::text[])
              AND custom_fields ?| ${sql.array(keysArr)}::text[]
            RETURNING id
          `;
          cleanedDealsCount = updatedDeals.length;

          const clearedStates = await tx`
            DELETE FROM marketing_deal_classification_state s
            USING crm_deals d
            WHERE s.tenant_id = 'tecfag'
              AND d.tenant_id = 'tecfag'
              AND s.deal_id = d.id
              AND d.pipeline_id = ANY(${sql.array(nonCommercialPipeIds)}::text[])
            RETURNING s.deal_id
          `.catch(() => []);
          clearedStatesCount = clearedStates.length;
        }

        if (commercialPipeIds.length > 0) {
          const ownerBiasDeals = await tx`
            SELECT DISTINCT a.deal_id
            FROM marketing_cwr_classification_audits a
            INNER JOIN crm_deals d
              ON d.id = a.deal_id AND d.tenant_id = 'tecfag'
            LEFT JOIN marketing_deal_classification_state s
              ON s.deal_id = a.deal_id AND s.tenant_id = 'tecfag'
            WHERE a.tenant_id = 'tecfag'
              AND a.status = 'applied'
              AND d.pipeline_id = ANY(${sql.array(commercialPipeIds)}::text[])
              AND COALESCE(s.manual_locked, false) = false
              AND (
                a.rationale ILIKE '%setor do owner%'
                OR a.rationale ILIKE '%setor do respons%'
                OR a.rationale ILIKE '%divis_o do vendedor%'
                OR a.rationale ILIKE '%divis_o do owner%'
              )
          `.catch(() => []);

          for (const row of ownerBiasDeals) {
            const dealId = String(row.deal_id || "");
            if (!dealId) continue;
            await tx`
              INSERT INTO marketing_deal_classification_state (
                tenant_id, deal_id, manual_locked, pending_triggers, next_reeval_at, updated_at
              )
              VALUES (
                'tecfag', ${dealId}, false, '["owner_changed"]'::jsonb, NOW(), NOW()
              )
              ON CONFLICT (tenant_id, deal_id) DO UPDATE
              SET pending_triggers = '["owner_changed"]'::jsonb,
                  next_reeval_at = NOW(),
                  updated_at = NOW()
              WHERE marketing_deal_classification_state.manual_locked = false
            `;
            requeuedOwnerBiasCount++;
          }
        }

        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${tecfagCleanNonCommercialCwrName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${tecfagCleanNonCommercialCwrName} concluída (cleanedDeals=${cleanedDealsCount}, clearedStates=${clearedStatesCount}, requeuedOwnerBias=${requeuedOwnerBiasCount}).`,
        );
      });
    } else {
      console.log(
        `[platform migration] ${tecfagCleanNonCommercialCwrName} já aplicada anteriormente.`,
      );
    }

    // 10k. Liberar leitura de histórico finalizado (somente leitura) para o grupo Vendedor da Tecfag
    // complementando a trava restrictToOwnChats (sem liberar aba Todos nem atendimentos ativos de terceiros,
    // preservando o tenant 'valem' 100% intocado — 03/12/2026)
    const tecfagVendedorClosedHistoryName =
      "enable_tecfag_vendedor_closed_history_2026_12_03_v1";
    const [appliedTecfagVendedorClosedHistory] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagVendedorClosedHistoryName}
    `;
    if (!appliedTecfagVendedorClosedHistory) {
      await sql.begin(async (tx) => {
        const patchChat = {
          canReadOwnClosedHistory: true,
          canReadAllClosedHistory: true,
        };
        const updatedGroups = await tx`
          UPDATE access_groups
          SET permissions = jsonb_set(
            COALESCE(permissions, '{}'::jsonb),
            '{chat}',
            COALESCE(permissions -> 'chat', '{}'::jsonb) || ${tx.json(patchChat)},
            true
          )
          WHERE tenant_id = 'tecfag'
            AND LOWER(TRIM(name)) LIKE 'vendedor%'
          RETURNING id, name
        `;
        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${tecfagVendedorClosedHistoryName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${tecfagVendedorClosedHistoryName} concluída (${updatedGroups.length} grupo(s) atualizado(s)).`,
        );
      });
    } else {
      console.log(
        `[platform migration] ${tecfagVendedorClosedHistoryName} já aplicada anteriormente.`,
      );
    }

    // 10l. Liberar consulta somente leitura de qualquer conversa pela Base de Clientes/CRM
    // (inclusive atendimentos ativos de outros operadores, na fila ou com o Fagner IA)
    // para o grupo Vendedor da Tecfag — mantendo filtros/abas da sidebar estritamente restritos
    // e bloqueando toda e qualquer ação, preservando o tenant 'valem' 100% intocado (04/12/2026)
    const tecfagVendedorReadOnlyLookupName =
      "enable_tecfag_vendedor_readonly_lookup_2026_12_04_v1";
    const [appliedTecfagVendedorReadOnlyLookup] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagVendedorReadOnlyLookupName}
    `;
    if (!appliedTecfagVendedorReadOnlyLookup) {
      await sql.begin(async (tx) => {
        const patchChat = {
          canReadAllConversationsReadOnly: true,
        };
        const updatedGroups = await tx`
          UPDATE access_groups
          SET permissions = jsonb_set(
            COALESCE(permissions, '{}'::jsonb),
            '{chat}',
            COALESCE(permissions -> 'chat', '{}'::jsonb) || ${tx.json(patchChat)},
            true
          )
          WHERE tenant_id = 'tecfag'
            AND LOWER(TRIM(name)) LIKE 'vendedor%'
          RETURNING id, name
        `;
        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${tecfagVendedorReadOnlyLookupName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${tecfagVendedorReadOnlyLookupName} concluída (${updatedGroups.length} grupo(s) atualizado(s)).`,
        );
      });
    } else {
      console.log(
        `[platform migration] ${tecfagVendedorReadOnlyLookupName} já aplicada anteriormente.`,
      );
    }

    // 10c. Regra de roteamento pós-resposta da Campanha ABM Dezembro 2026 (exclusiva tenant 'tecfag',
    // preservando 'valem' intocado): ao receber resposta a qualquer template `abm_dez26_*`,
    // desativa o Fagner IA e faz rodízio isolado exclusivamente entre os 6 operadores Personnalité definidos:
    // Diana Vieira, Denis Menezes, Pamela Titato, Adriano Ordonho, R. Lucas (Lucas Rosenvaldo) e Marcelo Nardelli.
    const tecfagAbmDez26RoutingMigrationName = "seed_tecfag_abm_dez26_template_reply_routing_v1";
    const [abmDez26RoutingAlreadyApplied] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagAbmDez26RoutingMigrationName}
    `;
    if (!abmDez26RoutingAlreadyApplied) {
      await sql.begin(async (tx) => {
        const [tecfagTenant] = await tx`SELECT id FROM tenants WHERE id = 'tecfag' LIMIT 1`;
        if (tecfagTenant) {
          const targetOperatorIds = [
            "op-1791376744668", // Diana Vieira (Personnalité)
            "op-1794223754650", // Denis Menezes (Personnalité)
            "op-1794224168499", // Pamela Titato (Personnalité)
            "op-1791376660777", // Adriano Ordonho (Personnalité)
            "op-1791376812068", // R. Lucas / Lucas Rosenvaldo (Personnalité)
            "op-1791376825772", // Marcelo Nardelli (Personnalité)
          ];
          const existingOps = await tx`
            SELECT id FROM operators
            WHERE tenant_id = 'tecfag'
              AND id = ANY(${targetOperatorIds})
          `;
          const existingOpSet = new Set(existingOps.map((r) => String(r.id)));
          const validatedOperatorIds = targetOperatorIds.filter((id) => existingOpSet.has(id));

          const [personnaliteSec] = await tx`
            SELECT id FROM sectors
            WHERE tenant_id = 'tecfag'
              AND id = 'sec-1793186160332'
            LIMIT 1
          `;

          if (validatedOperatorIds.length > 0) {
            const abmRule = {
              id: "abm_dez26_personnalite",
              name: "Campanha ABM Dezembro 2026 — Personnalité",
              enabled: true,
              templateNames: [
                "abm_dez26_fechados_complementar",
                "abm_dez26_p01_desistencia_maq",
                "abm_dez26_p01_desistencia_sem_maq",
                "abm_dez26_p02_valor_acima_maq",
                "abm_dez26_p09_solucao_maq",
              ],
              templateNamePrefixes: ["abm_dez26_"],
              bypassAiSdr: true,
              operatorIds: validatedOperatorIds,
              sectorId: personnaliteSec?.id || null,
              updateContactWallet: true,
              respectExistingWallet: false,
              ignoreUraAutoReplies: true,
              maxAgeHours: 720,
              cursorIndex: 0,
              countsByOperatorId: {},
              lastAssignedAt: null,
              history: [],
            };

            const [existingCfg] = await tx`
              SELECT id, config FROM agent_configs
              WHERE tenant_id = 'tecfag'
                AND agent_type = 'template_reply_routing'
              LIMIT 1
            `;

            if (existingCfg) {
              const prevConfig =
                existingCfg.config && typeof existingCfg.config === "object"
                  ? existingCfg.config
                  : {};
              const prevRules = Array.isArray(prevConfig.rules) ? prevConfig.rules : [];
              const hasRuleAlready = prevRules.some(
                (r) => r && typeof r === "object" && r.id === abmRule.id,
              );
              if (!hasRuleAlready) {
                const nextConfig = {
                  version: 1,
                  rules: [...prevRules, abmRule],
                };
                await tx`
                  UPDATE agent_configs
                  SET enabled = 1,
                      config = ${tx.json(nextConfig)},
                      updated_at = NOW()
                  WHERE id = ${existingCfg.id} AND tenant_id = 'tecfag'
                `;
              }
            } else {
              const nextConfig = { version: 1, rules: [abmRule] };
              await tx`
                INSERT INTO agent_configs (id, tenant_id, agent_type, enabled, config, created_at, updated_at)
                VALUES (
                  'tpl-routing-tecfag',
                  'tecfag',
                  'template_reply_routing',
                  1,
                  ${tx.json(nextConfig)},
                  NOW(),
                  NOW()
                )
                ON CONFLICT (id) DO NOTHING
              `;
            }

            console.log(
              `[platform migration] ${tecfagAbmDez26RoutingMigrationName} concluída (${validatedOperatorIds.length} operador(es) Personnalité configurados).`,
            );
          } else {
            console.log(
              `[platform migration] ${tecfagAbmDez26RoutingMigrationName} ignorada (operadores alvo ausentes neste banco).`,
            );
          }
        }
        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${tecfagAbmDez26RoutingMigrationName})
          ON CONFLICT (name) DO NOTHING
        `;
      });
    } else {
      console.log(
        `[platform migration] ${tecfagAbmDez26RoutingMigrationName} já aplicada anteriormente.`,
      );
    }

    // 10d. Atualização v2 da regra `abm_dez26_personnalite` (exclusiva tenant 'tecfag', preservando 'valem'):
    // habilita `respectExistingWallet: true` para respeitar o vendedor nominal pré-atribuído na carteira
    // (ex.: frente de e-mail ABM com Diana/Denis/Pamela), mantendo o rodízio exclusivo como fallback
    // e preservando intactos cursorIndex, contadores e histórico acumulados.
    const tecfagAbmDez26WalletMigrationName =
      "seed_tecfag_abm_dez26_template_reply_routing_respect_wallet_v2";
    const [abmDez26WalletAlreadyApplied] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${tecfagAbmDez26WalletMigrationName}
    `;
    if (!abmDez26WalletAlreadyApplied) {
      await sql.begin(async (tx) => {
        const [existingCfg] = await tx`
          SELECT id, config FROM agent_configs
          WHERE tenant_id = 'tecfag'
            AND agent_type = 'template_reply_routing'
          LIMIT 1
        `;
        if (existingCfg && existingCfg.config && typeof existingCfg.config === "object") {
          const prevRules = Array.isArray(existingCfg.config.rules) ? existingCfg.config.rules : [];
          let updatedCount = 0;
          const nextRules = prevRules.map((rule) => {
            if (rule && typeof rule === "object" && rule.id === "abm_dez26_personnalite") {
              updatedCount++;
              return { ...rule, respectExistingWallet: true };
            }
            return rule;
          });
          if (updatedCount > 0) {
            await tx`
              UPDATE agent_configs
              SET config = ${tx.json({ ...existingCfg.config, version: 1, rules: nextRules })},
                  updated_at = NOW()
              WHERE id = ${existingCfg.id} AND tenant_id = 'tecfag'
            `;
            console.log(
              `[platform migration] ${tecfagAbmDez26WalletMigrationName} concluída (respectExistingWallet=true em abm_dez26_personnalite).`,
            );
          } else {
            console.log(
              `[platform migration] ${tecfagAbmDez26WalletMigrationName} sem alteração (regra abm_dez26_personnalite não encontrada).`,
            );
          }
        } else {
          console.log(
            `[platform migration] ${tecfagAbmDez26WalletMigrationName} ignorada (configuração ausente neste banco).`,
          );
        }
        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${tecfagAbmDez26WalletMigrationName})
          ON CONFLICT (name) DO NOTHING
        `;
      });
    } else {
      console.log(
        `[platform migration] ${tecfagAbmDez26WalletMigrationName} já aplicada anteriormente.`,
      );
    }

    // 10.6. Backfill único de saneamento do histórico, autoria e espelhamento de triagem Fagner nos cards CRM (tenant tecfag)
    // Corrige: (1) operator_id falso em note-rd-*, (2) evento created import_rd em deal-rd-*, (3) notas note-rd-* a partir de custom_fields (FUNIL SDR),
    // (4) espelhamento retroativo de briefings finais (triage-note-*) e resumos de aprovação (note-fappr-*) nos cards vinculados,
    // (5) autoria RD Marketing em ev-rd-merge-*, (6) autoria humana real em crm_deal_events gravados como 'Sistema'.
    const crmHistoryAuthorshipBackfillName =
      "backfill_crm_history_authorship_and_triage_mirror_tecfag_2026_12_11";
    const [crmHistoryAuthorshipAlreadyApplied] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${crmHistoryAuthorshipBackfillName}
    `;
    if (!crmHistoryAuthorshipAlreadyApplied) {
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(1650547787, 85)`;
        const [recheck] = await tx`
          SELECT name FROM app_deploy_migrations WHERE name = ${crmHistoryAuthorshipBackfillName}
        `;
        if (recheck) return;
        const { runCrmHistoryAndAuthorshipBackfill } = await import(
          "./backfill-crm-history-and-authorship.mjs"
        );
        const backfillSummary = await runCrmHistoryAndAuthorshipBackfill(tx, {
          tenantId: "tecfag",
          applyMode: true,
        });
        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${crmHistoryAuthorshipBackfillName})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${crmHistoryAuthorshipBackfillName} concluída:`,
          JSON.stringify(backfillSummary),
        );
      });
    } else {
      console.log(
        `[platform migration] ${crmHistoryAuthorshipBackfillName} já aplicada anteriormente.`,
      );
    }

    // 10b. N3 (11/12/2026) — Backfill idempotente do nome real do operador em crm_action_history (remove "Operador"/"Sistema" quando há operator_id humano)
    const actionHistoryRealNamesMigration =
      "backfill_crm_action_history_real_operator_names_2026_12_11_v1";
    const [appliedActionHistoryRealNames] = await sql`
      SELECT name FROM app_deploy_migrations WHERE name = ${actionHistoryRealNamesMigration}
    `;
    if (!appliedActionHistoryRealNames) {
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${actionHistoryRealNamesMigration}))`;
        const [recheck] = await tx`
          SELECT name FROM app_deploy_migrations WHERE name = ${actionHistoryRealNamesMigration}
        `;
        if (recheck) return;
        const updatedRows = await tx`
          UPDATE crm_action_history h
          SET
            operator_name = o.name,
            details = CASE
              WHEN h.details IS NOT NULL AND jsonb_typeof(h.details) = 'object'
                THEN jsonb_set(h.details, '{actorName}', to_jsonb(o.name), true)
              ELSE h.details
            END
          FROM operators o
          WHERE h.tenant_id = o.tenant_id
            AND h.operator_id = o.id
            AND COALESCE(h.source_channel, '') NOT IN ('mcp', 'webhook')
            AND COALESCE(h.actor_type, 'human') = 'human'
            AND (
              h.operator_name IS NULL
              OR LOWER(TRIM(h.operator_name)) IN ('operador', 'operator', 'sistema', 'system', '')
              OR LOWER(TRIM(COALESCE(h.details->>'actorName', ''))) IN ('operador', 'operator', 'sistema', 'system')
            )
          RETURNING h.id
        `;
        await tx`
          INSERT INTO app_deploy_migrations (name)
          VALUES (${actionHistoryRealNamesMigration})
          ON CONFLICT (name) DO NOTHING
        `;
        console.log(
          `[platform migration] ${actionHistoryRealNamesMigration} concluída: ${updatedRows.length} registros atualizados com nome real do operador.`,
        );
      });
    } else {
      console.log(
        `[platform migration] ${actionHistoryRealNamesMigration} já aplicada anteriormente.`,
      );
    }

    // 11. Higienização contínua de sectors.operator_ids (remove IDs de operadores órfãos/excluídos e deduplica por setor)
    try {
      const [allSectors, allOperators] = await Promise.all([
        sql`SELECT id, tenant_id, name, operator_ids FROM sectors`,
        sql`SELECT id, tenant_id FROM operators`,
      ]);
      const validByTenant = new Map();
      for (const op of allOperators) {
        const tId = String(op.tenant_id || "");
        if (!validByTenant.has(tId)) validByTenant.set(tId, new Set());
        validByTenant.get(tId).add(String(op.id));
      }

      let sectorsCleanedCount = 0;
      let orphanRefsRemovedCount = 0;
      for (const sec of allSectors) {
        const tId = String(sec.tenant_id || "");
        const validSet = validByTenant.get(tId) || new Set();
        const rawIds = Array.isArray(sec.operator_ids) ? sec.operator_ids : [];
        const cleanIds = Array.from(
          new Set(
            rawIds.filter((id) => typeof id === "string" && validSet.has(id)),
          ),
        );
        const changed =
          rawIds.length !== cleanIds.length ||
          rawIds.some((id, idx) => id !== cleanIds[idx]);
        if (changed) {
          orphanRefsRemovedCount += Math.max(0, rawIds.length - cleanIds.length);
          sectorsCleanedCount++;
          await sql`
            UPDATE sectors
            SET operator_ids = ${sql.json(cleanIds)}
            WHERE id = ${sec.id} AND tenant_id = ${tId}
          `;
        }
      }
      if (sectorsCleanedCount > 0) {
        console.log(
          `[platform migration] Higienização de setores concluída: ${sectorsCleanedCount} setor(es) atualizado(s), ${orphanRefsRemovedCount} referência(s) órfã(s)/duplicada(s) removida(s).`,
        );
      }
    } catch (secCleanErr) {
      console.warn(
        "[platform migration] Aviso ao higienizar sectors.operator_ids:",
        secCleanErr?.message || secCleanErr,
      );
    }
  } catch (error) {
    console.error(
      "[platform migration] Falha crítica ao aplicar migrações estruturais DDL:",
      error,
    );
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
