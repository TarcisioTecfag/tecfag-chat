/**
 * one-on-one-pdf-renderer.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Renderizador binário nativo de PDF Widescreen 16:9 (960 × 540 pt) usando pdf-lib.
 *
 * Layout executivo fiel ao deck de 15 slides de Feedback Mensal / One-on-One:
 *   - Paleta limpa: fundo branco, títulos #24252A, subtítulos #5B6069,
 *     cartões suaves #F8F9FB, borda #E2E8F0 e cor institucional por tenant
 *     (parametrizada sem hardcoding de tenant em lógica de dados).
 *   - Dois modos nativos:
 *       1) mode = "team": Deck completo do setor/gestão (Resumo, Volume vs. Anterior,
 *          Tempos Média/Mediana, SLA & NPS IA, Recorrências & Peças Faltantes,
 *          Destaques do Período, 1 slide individual por operador, Casos Críticos
 *          paginados, Prioridades do Próximo Ciclo e Critérios de Leitura).
 *       2) mode = "individual": PDF privado 1:1 do colaborador (5 slides sem expor colegas).
 */

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import {
  formatDurationShortPt,
  type OneOnOneDeckPayload,
  type OneOnOneOperatorSlide,
} from "./one-on-one-deck-builder";

const SLIDE_W = 960;
const SLIDE_H = 540;
const MARGIN_X = 48;

const COLOR_TITLE = rgb(0x24 / 255, 0x25 / 255, 0x2a / 255); // #24252A
const COLOR_MUTED = rgb(0x5b / 255, 0x60 / 255, 0x69 / 255); // #5B6069
const COLOR_LIGHT_TEXT = rgb(0x7c / 255, 0x82 / 255, 0x8d / 255);
const COLOR_BORDER = rgb(0xe2 / 255, 0xe8 / 255, 0xf0 / 255); // #E2E8F0
const COLOR_CARD_BG = rgb(0xf8 / 255, 0xf9 / 255, 0xfb / 255); // #F8F9FB
const COLOR_ROW_ALT = rgb(0xf4 / 255, 0xf6 / 255, 0xf9 / 255);
const COLOR_WHITE = rgb(1, 1, 1);
const COLOR_GREEN = rgb(0x05 / 255, 0x96 / 255, 0x69 / 255);
const COLOR_AMBER = rgb(0xd9 / 255, 0x77 / 255, 0x06 / 255);
const COLOR_RED = rgb(0xdc / 255, 0x26 / 255, 0x26 / 255);

function resolveAccentColor(companyName: string): RGB {
  const lower = (companyName || "").toLowerCase();
  if (lower.includes("tecfag")) {
    return rgb(0xac / 255, 0x1c / 255, 0x28 / 255); // #AC1C28 (exato do PPTX)
  }
  return rgb(0x1d / 255, 0x4e / 255, 0xd8 / 255); // #1D4ED8 (institucional neutro)
}

/**
 * Sanitiza texto para WinAnsiEncoding (StandardFonts do pdf-lib) preservando 100%
 * da acentuação PT-BR e convertendo símbolos/emojis que quebrariam o encode.
 */
export function safeWinAnsi(input: string | number | null | undefined): string {
  const str = String(input ?? "");
  return (
    str
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/[—–−]/g, "-")
      .replace(/…/g, "...")
      .replace(/→/g, "->")
      .replace(/≥/g, ">=")
      .replace(/≤/g, "<=")
      .replace(/×/g, "x")
      .replace(/•/g, "·")
      .replace(/\u00a0/g, " ")
      // Remove caracteres fora da faixa ISO-8859-1 / WinAnsi básica (emojis, etc.)
      .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "")
      .trim()
  );
}

function wrapLines(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
  maxLines = 6,
): string[] {
  const clean = safeWinAnsi(text).replace(/\n+/g, " ");
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      // Quebra palavra muito longa se necessário
      if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
        let cut = word;
        while (cut.length > 3 && font.widthOfTextAtSize(`${cut}...`, fontSize) > maxWidth) {
          cut = cut.slice(0, -1);
        }
        current = `${cut}...`;
      } else {
        current = word;
      }
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines && words.length > 0) {
    const last = lines[maxLines - 1];
    if (font.widthOfTextAtSize(last, fontSize) > maxWidth - 10) {
      lines[maxLines - 1] = `${last.slice(0, Math.max(0, last.length - 3))}...`;
    }
  }
  return lines;
}

function truncateText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string {
  const clean = safeWinAnsi(text);
  if (font.widthOfTextAtSize(clean, fontSize) <= maxWidth) return clean;
  let cut = clean;
  while (cut.length > 2 && font.widthOfTextAtSize(`${cut}...`, fontSize) > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
}

interface SlideCtx {
  doc: PDFDocument;
  fontRegular: PDFFont;
  fontBold: PDFFont;
  accent: RGB;
  brandHeader: string;
  footerLeft: string;
  slideIndex: number;
}

function createSlide(ctx: SlideCtx, title: string, subtitle: string): PDFPage {
  ctx.slideIndex += 1;
  const page = ctx.doc.addPage([SLIDE_W, SLIDE_H]);

  // Fundo branco limpo
  page.drawRectangle({ x: 0, y: 0, width: SLIDE_W, height: SLIDE_H, color: COLOR_WHITE });

  // Faixa fina institucional no topo
  page.drawRectangle({ x: 0, y: SLIDE_H - 5, width: SLIDE_W, height: 5, color: ctx.accent });

  // Kicker (ex: GRUPO TECFAG  /  PÓS-VENDA & SUPORTE)
  page.drawText(safeWinAnsi(ctx.brandHeader.toUpperCase()), {
    x: MARGIN_X,
    y: SLIDE_H - 40,
    size: 10,
    font: ctx.fontBold,
    color: ctx.accent,
  });

  // Título principal
  page.drawText(truncateText(title, ctx.fontBold, 26, SLIDE_W - MARGIN_X * 2), {
    x: MARGIN_X,
    y: SLIDE_H - 76,
    size: 26,
    font: ctx.fontBold,
    color: COLOR_TITLE,
  });

  // Subtítulo
  if (subtitle) {
    page.drawText(truncateText(subtitle, ctx.fontRegular, 13, SLIDE_W - MARGIN_X * 2), {
      x: MARGIN_X,
      y: SLIDE_H - 100,
      size: 13,
      font: ctx.fontRegular,
      color: COLOR_MUTED,
    });
  }

  // Linha divisória sutil no rodapé
  page.drawLine({
    start: { x: MARGIN_X, y: 40 },
    end: { x: SLIDE_W - MARGIN_X, y: 40 },
    thickness: 0.75,
    color: COLOR_BORDER,
  });

  // Rodapé esquerdo (PERÍODO / FEEDBACK MENSAL)
  page.drawText(safeWinAnsi(ctx.footerLeft.toUpperCase()), {
    x: MARGIN_X,
    y: 22,
    size: 9,
    font: ctx.fontBold,
    color: COLOR_LIGHT_TEXT,
  });

  // Número do slide à direita (01, 02, ...)
  const numStr = String(ctx.slideIndex).padStart(2, "0");
  const numW = ctx.fontBold.widthOfTextAtSize(numStr, 11);
  page.drawText(numStr, {
    x: SLIDE_W - MARGIN_X - numW,
    y: 21,
    size: 11,
    font: ctx.fontBold,
    color: ctx.accent,
  });

  return page;
}

function drawBigNumberCard(
  page: PDFPage,
  ctx: SlideCtx,
  opts: {
    x: number;
    y: number;
    w: number;
    h: number;
    value: string;
    label: string;
    sub?: string;
    valueColor?: RGB;
  },
) {
  page.drawRectangle({
    x: opts.x,
    y: opts.y,
    width: opts.w,
    height: opts.h,
    color: COLOR_CARD_BG,
    borderColor: COLOR_BORDER,
    borderWidth: 1,
  });
  // Acento lateral esquerdo fino
  page.drawRectangle({
    x: opts.x,
    y: opts.y,
    width: 4,
    height: opts.h,
    color: opts.valueColor ?? ctx.accent,
  });

  page.drawText(truncateText(opts.value, ctx.fontBold, 34, opts.w - 32), {
    x: opts.x + 20,
    y: opts.y + opts.h - 54,
    size: 34,
    font: ctx.fontBold,
    color: opts.valueColor ?? COLOR_TITLE,
  });

  page.drawText(truncateText(opts.label, ctx.fontBold, 12, opts.w - 32), {
    x: opts.x + 20,
    y: opts.y + opts.h - 78,
    size: 12,
    font: ctx.fontBold,
    color: COLOR_MUTED,
  });

  if (opts.sub) {
    const lines = wrapLines(opts.sub, ctx.fontRegular, 10, opts.w - 32, 2);
    lines.forEach((line, idx) => {
      page.drawText(line, {
        x: opts.x + 20,
        y: opts.y + opts.h - 98 - idx * 14,
        size: 10,
        font: ctx.fontRegular,
        color: COLOR_LIGHT_TEXT,
      });
    });
  }
}

function drawTable(
  page: PDFPage,
  ctx: SlideCtx,
  opts: {
    x: number;
    topY: number;
    columns: Array<{ label: string; width: number; align?: "left" | "right" }>;
    rows: string[][];
    rowHeight?: number;
  },
) {
  const rowH = opts.rowHeight ?? 28;
  const totalW = opts.columns.reduce((s, c) => s + c.width, 0);

  // Header
  page.drawRectangle({
    x: opts.x,
    y: opts.topY - rowH,
    width: totalW,
    height: rowH,
    color: COLOR_TITLE,
  });

  let cx = opts.x;
  for (const col of opts.columns) {
    const lbl = truncateText(col.label, ctx.fontBold, 10, col.width - 14);
    const tx =
      col.align === "right" ? cx + col.width - 8 - ctx.fontBold.widthOfTextAtSize(lbl, 10) : cx + 8;
    page.drawText(lbl, {
      x: tx,
      y: opts.topY - rowH + 9,
      size: 10,
      font: ctx.fontBold,
      color: COLOR_WHITE,
    });
    cx += col.width;
  }

  // Rows
  opts.rows.forEach((row, rIdx) => {
    const rowTop = opts.topY - rowH * (rIdx + 1);
    const rowBottom = rowTop - rowH;
    if (rIdx % 2 === 1) {
      page.drawRectangle({
        x: opts.x,
        y: rowBottom,
        width: totalW,
        height: rowH,
        color: COLOR_ROW_ALT,
      });
    }
    page.drawLine({
      start: { x: opts.x, y: rowBottom },
      end: { x: opts.x + totalW, y: rowBottom },
      thickness: 0.5,
      color: COLOR_BORDER,
    });

    let rx = opts.x;
    opts.columns.forEach((col, cIdx) => {
      const val = truncateText(
        row[cIdx] ?? "-",
        cIdx === 0 ? ctx.fontBold : ctx.fontRegular,
        10.5,
        col.width - 14,
      );
      const font = cIdx === 0 ? ctx.fontBold : ctx.fontRegular;
      const tx =
        col.align === "right" ? rx + col.width - 8 - font.widthOfTextAtSize(val, 10.5) : rx + 8;
      page.drawText(val, {
        x: tx,
        y: rowBottom + 9,
        size: 10.5,
        font,
        color: cIdx === 0 ? COLOR_TITLE : COLOR_MUTED,
      });
      rx += col.width;
    });
  });
}

function drawOperatorOneOnOneSlide(ctx: SlideCtx, op: OneOnOneOperatorSlide, periodLabel: string) {
  const page = createSlide(
    ctx,
    op.operatorName,
    `Feedback individual · ${op.sectorName} · ${periodLabel}`,
  );

  const cardW = (SLIDE_W - MARGIN_X * 2 - 28) / 3;
  const topY = 290;
  const cardH = 122;

  drawBigNumberCard(page, ctx, {
    x: MARGIN_X,
    y: topY,
    w: cardW,
    h: cardH,
    value: String(op.handledCurrent),
    label: "Atendimentos no período",
    sub: `${op.completedCurrent} finalizados${
      op.handledDelta !== null
        ? ` · ${op.handledDelta >= 0 ? "+" : ""}${op.handledDelta} vs. ant.`
        : ""
    }`,
  });

  drawBigNumberCard(page, ctx, {
    x: MARGIN_X + cardW + 14,
    y: topY,
    w: cardW,
    h: cardH,
    value: op.npsIndex !== null ? `NPS ${op.npsIndex}` : op.slaPct !== null ? `${op.slaPct}%` : "-",
    label: op.npsIndex !== null ? "NPS Implícito (IA)" : "Cumprimento de SLA",
    sub:
      op.npsIndex !== null
        ? `Nota média ${op.avgNps10 ?? "-"}/10 · ${op.auditedCount} aval.`
        : `${op.slaSampleCount} ciclos medidos`,
    valueColor:
      op.npsIndex !== null
        ? op.npsIndex >= 50
          ? COLOR_GREEN
          : op.npsIndex >= 0
            ? COLOR_AMBER
            : COLOR_RED
        : ctx.accent,
  });

  drawBigNumberCard(page, ctx, {
    x: MARGIN_X + (cardW + 14) * 2,
    y: topY,
    w: cardW,
    h: cardH,
    value: formatDurationShortPt(op.medianResponseSeconds ?? op.avgResponseSeconds),
    label: "Mediana de resposta",
    sub: `Média: ${formatDurationShortPt(op.avgResponseSeconds)}${
      op.slaPct !== null ? ` · SLA ${op.slaPct}%` : ""
    }`,
  });

  // 3 Blocos horizontais: Ponto forte / Ponto de atenção / Foco (fiel aos slides 07-11)
  const blocks: Array<{ label: string; text: string; barColor: RGB }> = [
    { label: "Ponto forte", text: op.strengths, barColor: COLOR_GREEN },
    { label: "Ponto de atenção", text: op.attention, barColor: COLOR_AMBER },
    { label: "Foco para o próximo ciclo", text: op.focus, barColor: ctx.accent },
  ];

  const boxW = (SLIDE_W - MARGIN_X * 2 - 28) / 3;
  const boxY = 66;
  const boxH = 200;

  blocks.forEach((b, idx) => {
    const bx = MARGIN_X + idx * (boxW + 14);
    page.drawRectangle({
      x: bx,
      y: boxY,
      width: boxW,
      height: boxH,
      color: COLOR_CARD_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    page.drawRectangle({
      x: bx,
      y: boxY + boxH - 4,
      width: boxW,
      height: 4,
      color: b.barColor,
    });
    page.drawText(safeWinAnsi(b.label), {
      x: bx + 16,
      y: boxY + boxH - 28,
      size: 13,
      font: ctx.fontBold,
      color: COLOR_TITLE,
    });
    const lines = wrapLines(b.text, ctx.fontRegular, 11.5, boxW - 32, 8);
    lines.forEach((line, lIdx) => {
      page.drawText(line, {
        x: bx + 16,
        y: boxY + boxH - 52 - lIdx * 17,
        size: 11.5,
        font: ctx.fontRegular,
        color: COLOR_MUTED,
      });
    });
  });
}

export async function renderOneOnOneDeckPdf(deck: OneOnOneDeckPayload): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(safeWinAnsi(`${deck.companyName} - Feedback Mensal (${deck.periodLabel})`));
  doc.setAuthor(safeWinAnsi(deck.companyName));
  doc.setSubject(safeWinAnsi(`Apresentação de Resultados e One-on-One - ${deck.scopeLabel}`));

  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const accent = resolveAccentColor(deck.companyName);

  const ctx: SlideCtx = {
    doc,
    fontRegular,
    fontBold,
    accent,
    brandHeader: `${deck.companyName}   /   ${deck.scopeLabel}`,
    footerLeft: `${deck.periodLabel}   /   ${
      deck.mode === "individual" ? "FEEDBACK ONE-ON-ONE" : "FEEDBACK MENSAL"
    }`,
    slideIndex: 0,
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // MODO INDIVIDUAL (PRIVADO 1:1 — SEM EXPOR COLEGAS)
  // ═══════════════════════════════════════════════════════════════════════════
  if (deck.mode === "individual") {
    const op = deck.operators[0];
    if (op) {
      // Slide 01 — Ficha Principal 1:1 do Operador
      drawOperatorOneOnOneSlide(ctx, op, deck.periodLabel);

      // Slide 02 — Evolução Comparativa (Período Anterior × Atual)
      const evoPage = createSlide(
        ctx,
        `Evolução comparativa · ${op.operatorName}`,
        deck.previousPeriodLabel
          ? `${deck.periodLabel} comparado a ${deck.previousPeriodLabel}`
          : `Desempenho consolidado em ${deck.periodLabel}`,
      );
      drawTable(evoPage, ctx, {
        x: MARGIN_X,
        topY: 400,
        columns: [
          { label: "Indicador", width: 320 },
          { label: deck.previousPeriodLabel || "Anterior", width: 170, align: "right" },
          { label: deck.periodLabel, width: 170, align: "right" },
          { label: "Observação / Variação", width: 204, align: "right" },
        ],
        rows: [
          [
            "Atendimentos conduzidos",
            String(op.handledPrevious),
            String(op.handledCurrent),
            op.handledDelta !== null
              ? `${op.handledDelta >= 0 ? "+" : ""}${op.handledDelta} atend.`
              : "-",
          ],
          [
            "Atendimentos finalizados",
            "-",
            String(op.completedCurrent),
            op.handledCurrent > 0
              ? `${Math.round((op.completedCurrent / op.handledCurrent) * 100)}% do volume`
              : "-",
          ],
          [
            "Mediana de resposta",
            "-",
            formatDurationShortPt(op.medianResponseSeconds),
            `Média: ${formatDurationShortPt(op.avgResponseSeconds)}`,
          ],
          [
            "Cumprimento de SLA",
            "-",
            op.slaPct !== null ? `${op.slaPct}%` : "-",
            `${op.slaSampleCount} ciclos medidos`,
          ],
          [
            "NPS Implícito (IA)",
            "-",
            op.npsIndex !== null ? `${op.npsIndex} (${op.avgNps10}/10)` : "-",
            `${op.promoters}P / ${op.passives}N / ${op.detractors}D`,
          ],
          [
            "Ciclos acima de 24h",
            "-",
            String(op.over24hCount),
            op.over24hCount === 0 ? "Dentro do controle" : "Revisar casos",
          ],
        ],
        rowHeight: 34,
      });

      // Slide 03 — Recorrências Atendidas pelo Operador
      if (op.topCategories.length > 0 || deck.recurrences.byMachine.length > 0) {
        const recPage = createSlide(
          ctx,
          "Principais demandas & recorrências",
          `Composição dos atendimentos de ${op.operatorName} em ${deck.periodLabel}`,
        );
        drawTable(recPage, ctx, {
          x: MARGIN_X,
          topY: 400,
          columns: [
            { label: "Categoria de Recorrência", width: 520 },
            { label: "Ocorrências", width: 160, align: "right" },
            { label: "Participação", width: 184, align: "right" },
          ],
          rows:
            op.topCategories.length > 0
              ? op.topCategories.map((c) => [
                  c.label,
                  String(c.count),
                  op.auditedCount > 0 ? `${Math.round((c.count / op.auditedCount) * 100)}%` : "-",
                ])
              : [["Sem recorrências classificadas neste recorte", "0", "-"]],
          rowHeight: 32,
        });
      }

      // Slide 04 — Casos para Revisão Conjunta (somente deste operador!)
      if (deck.criticalCases.length > 0) {
        const critPage = createSlide(
          ctx,
          "Casos para conferência conjunta",
          `Atendimentos de ${op.operatorName} com oportunidade de melhoria`,
        );
        drawTable(critPage, ctx, {
          x: MARGIN_X,
          topY: 400,
          columns: [
            { label: "Cliente", width: 250 },
            { label: "Categoria", width: 220 },
            { label: "Máquina", width: 150 },
            { label: "Motivo / Indicador", width: 244, align: "right" },
          ],
          rows: deck.criticalCases
            .slice(0, 9)
            .map((c) => [c.contactName, c.categoryLabel, c.machineModel || "-", c.reasonLabel]),
          rowHeight: 30,
        });
      }
    }

    // Slide Final — Critérios de Leitura
    const methPage = createSlide(
      ctx,
      "Critérios de leitura",
      `Metodologia aplicada ao feedback individual · ${deck.periodLabel}`,
    );
    drawMethodologyBlocks(methPage, ctx, deck);

    return doc.save();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // MODO TEAM (DECK COMPLETO DA EQUIPE / SETOR — ESTILO 15 SLIDES)
  // ═══════════════════════════════════════════════════════════════════════════

  // Slide 01 — Capa & Resumo Executivo
  {
    const page = createSlide(
      ctx,
      `Resultados · ${deck.scopeLabel}`,
      `${deck.periodLabel} · Feedback mensal por operador`,
    );
    const cardW = (SLIDE_W - MARGIN_X * 2 - 28) / 3;
    const cardY = 265;
    const cardH = 140;

    drawBigNumberCard(page, ctx, {
      x: MARGIN_X,
      y: cardY,
      w: cardW,
      h: cardH,
      value: String(deck.executive.totalHandled),
      label: "Atendimentos no período",
      sub: `${deck.executive.totalCompleted} finalizados${
        deck.executive.handledDeltaPct !== null
          ? ` (${deck.executive.handledDeltaPct >= 0 ? "+" : ""}${deck.executive.handledDeltaPct}% vs. ant.)`
          : ""
      }`,
    });

    drawBigNumberCard(page, ctx, {
      x: MARGIN_X + cardW + 14,
      y: cardY,
      w: cardW,
      h: cardH,
      value:
        deck.executive.npsIndex !== null
          ? `NPS ${deck.executive.npsIndex}`
          : deck.executive.overallSlaPct !== null
            ? `${deck.executive.overallSlaPct}%`
            : "-",
      label: deck.executive.npsIndex !== null ? "NPS Implícito (IA)" : "SLA Cumprido",
      sub:
        deck.executive.npsIndex !== null
          ? `Média ${deck.executive.avgNps10}/10 · ${deck.executive.promotersPct}% promotores`
          : `${deck.executive.withinSlaCount} de ${deck.executive.totalSlaSamples} respostas`,
      valueColor:
        deck.executive.npsIndex !== null && deck.executive.npsIndex >= 50
          ? COLOR_GREEN
          : ctx.accent,
    });

    drawBigNumberCard(page, ctx, {
      x: MARGIN_X + (cardW + 14) * 2,
      y: cardY,
      w: cardW,
      h: cardH,
      value: formatDurationShortPt(
        deck.executive.overallMedianSeconds ?? deck.executive.overallAvgSeconds,
      ),
      label: "Mediana de tempo de resposta",
      sub: `Média: ${formatDurationShortPt(deck.executive.overallAvgSeconds)} · SLA ${
        deck.executive.overallSlaPct !== null ? `${deck.executive.overallSlaPct}%` : "-"
      }`,
    });

    // Caixa de resumo executivo narrativo
    page.drawRectangle({
      x: MARGIN_X,
      y: 80,
      width: SLIDE_W - MARGIN_X * 2,
      height: 155,
      color: COLOR_CARD_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    const sumLines = wrapLines(
      deck.executive.summaryLine,
      ctx.fontRegular,
      14,
      SLIDE_W - MARGIN_X * 2 - 40,
      4,
    );
    sumLines.forEach((line, idx) => {
      page.drawText(line, {
        x: MARGIN_X + 20,
        y: 198 - idx * 22,
        size: 14,
        font: ctx.fontRegular,
        color: COLOR_TITLE,
      });
    });
    page.drawText(
      truncateText(
        `Gerado automaticamente em ${new Date(deck.generatedAt).toLocaleDateString("pt-BR")} · Inteligência ${deck.personaName} (Vertex AI)`,
        ctx.fontRegular,
        10,
        SLIDE_W - MARGIN_X * 2 - 40,
      ),
      {
        x: MARGIN_X + 20,
        y: 96,
        size: 10,
        font: ctx.fontRegular,
        color: COLOR_LIGHT_TEXT,
      },
    );
  }

  // Slide 02 — Volume por Operador (Anterior × Atual × Variação × %)
  if (deck.operators.length > 0) {
    const top3Share =
      Math.round(deck.operators.slice(0, 3).reduce((s, o) => s + o.sharePct, 0) * 10) / 10;
    const top3Names = deck.operators
      .slice(0, 3)
      .map((o) => o.operatorName.split(" ")[0])
      .join(", ");

    const page = createSlide(
      ctx,
      "Volume por operador",
      top3Names
        ? `${top3Names} concentram ${top3Share}% dos atendimentos de ${deck.periodLabel}.`
        : `Distribuição de atendimentos em ${deck.periodLabel}.`,
    );

    drawTable(page, ctx, {
      x: MARGIN_X,
      topY: 404,
      columns: [
        { label: "Operador", width: 250 },
        { label: "Setor", width: 170 },
        { label: deck.previousPeriodLabel ? "Anterior" : "Base Ant.", width: 105, align: "right" },
        { label: "Atual", width: 105, align: "right" },
        { label: "Variação", width: 114, align: "right" },
        { label: "% Período", width: 120, align: "right" },
      ],
      rows: deck.operators
        .slice(0, 10)
        .map((op) => [
          op.operatorName,
          op.sectorName,
          String(op.handledPrevious),
          String(op.handledCurrent),
          op.handledDelta !== null ? `${op.handledDelta >= 0 ? "+" : ""}${op.handledDelta}` : "-",
          `${op.sharePct}%`,
        ]),
      rowHeight: 30,
    });
  }

  // Slide 03 — Tempos & Qualidade por Operador (Média, Mediana, SLA, NPS IA, >24h)
  if (deck.operators.length > 0) {
    const page = createSlide(
      ctx,
      "Tempos e qualidade por operador",
      "Média e mediana sobre tempos de resposta positivos + NPS Implícito IA.",
    );

    const rows: string[][] = [
      [
        "Equipe (Consolidado)",
        `${deck.executive.totalSlaSamples}`,
        formatDurationShortPt(deck.executive.overallAvgSeconds),
        formatDurationShortPt(deck.executive.overallMedianSeconds),
        deck.executive.overallSlaPct !== null ? `${deck.executive.overallSlaPct}%` : "-",
        deck.executive.npsIndex !== null ? `${deck.executive.npsIndex}` : "-",
        String(deck.executive.over24hTotal),
      ],
      ...deck.operators
        .slice(0, 9)
        .map((op) => [
          op.operatorName,
          String(op.slaSampleCount),
          formatDurationShortPt(op.avgResponseSeconds),
          formatDurationShortPt(op.medianResponseSeconds),
          op.slaPct !== null ? `${op.slaPct}%` : "-",
          op.npsIndex !== null ? `${op.npsIndex} (${op.avgNps10})` : "-",
          String(op.over24hCount),
        ]),
    ];

    drawTable(page, ctx, {
      x: MARGIN_X,
      topY: 404,
      columns: [
        { label: "Operador", width: 224 },
        { label: "Ciclos", width: 85, align: "right" },
        { label: "Média", width: 110, align: "right" },
        { label: "Mediana", width: 110, align: "right" },
        { label: "SLA", width: 95, align: "right" },
        { label: "NPS IA", width: 130, align: "right" },
        { label: "Acima 24h", width: 110, align: "right" },
      ],
      rows,
      rowHeight: 30,
    });
  }

  // Slide 04 — SLA & Satisfação NPS Implícito (IA)
  {
    const page = createSlide(
      ctx,
      "SLA e satisfação implícita (NPS IA)",
      `${deck.periodLabel} · Avaliação contínua sem enquete manual ao cliente`,
    );
    const cardW = (SLIDE_W - MARGIN_X * 2 - 28) / 3;
    drawBigNumberCard(page, ctx, {
      x: MARGIN_X,
      y: 230,
      w: cardW,
      h: 155,
      value: deck.executive.overallSlaPct !== null ? `${deck.executive.overallSlaPct}%` : "-",
      label: "Respostas dentro do SLA",
      sub: `${deck.executive.withinSlaCount} de ${deck.executive.totalSlaSamples} ciclos medidos`,
    });
    drawBigNumberCard(page, ctx, {
      x: MARGIN_X + cardW + 14,
      y: 230,
      w: cardW,
      h: 155,
      value: `${deck.executive.promotersPct}%`,
      label: "Clientes Promotores (NPS 9-10)",
      sub: `Neutros: ${deck.executive.passivesPct}% · Detratores: ${deck.executive.detractorsPct}%`,
      valueColor: COLOR_GREEN,
    });
    drawBigNumberCard(page, ctx, {
      x: MARGIN_X + (cardW + 14) * 2,
      y: 230,
      w: cardW,
      h: 155,
      value:
        deck.executive.resolutionRatePct !== null ? `${deck.executive.resolutionRatePct}%` : "-",
      label: "Taxa de resolução identificada",
      sub: `Base de ${deck.executive.auditedCount} atendimentos analisados pela IA`,
    });

    page.drawText(
      truncateText(
        `NPS Implícito consolidado: ${deck.executive.npsIndex ?? "-"} (escala -100 a +100)${
          deck.executive.prevNpsIndex !== null
            ? ` frente a ${deck.executive.prevNpsIndex} em ${deck.previousPeriodLabel || "período anterior"}.`
            : "."
        }`,
        ctx.fontBold,
        12,
        SLIDE_W - MARGIN_X * 2,
      ),
      {
        x: MARGIN_X,
        y: 155,
        size: 12,
        font: ctx.fontBold,
        color: COLOR_TITLE,
      },
    );
  }

  // Slide 05 — Composição das Recorrências (Categorias + Máquinas / Peças Faltantes)
  {
    const topCat = deck.recurrences.byCategory[0];
    const page = createSlide(
      ctx,
      "Composição das recorrências (IA)",
      topCat
        ? `"${topCat.label}" lidera a demanda com ${topCat.sharePct}% dos casos classificados.`
        : "Principais motivos, máquinas e demandas sem estoque no período.",
    );

    const hasRightTable =
      deck.recurrences.byMachine.length > 0 || deck.recurrences.missingPartsTop.length > 0;

    if (hasRightTable) {
      drawTable(page, ctx, {
        x: MARGIN_X,
        topY: 400,
        columns: [
          { label: "Categoria de Recorrência", width: 270 },
          { label: "Casos", width: 75, align: "right" },
          { label: "%", width: 75, align: "right" },
        ],
        rows:
          deck.recurrences.byCategory.length > 0
            ? deck.recurrences.byCategory
                .slice(0, 9)
                .map((c) => [c.label, String(c.count), `${c.sharePct}%`])
            : [["Aguardando classificações IA", "0", "-"]],
        rowHeight: 30,
      });

      const rightRows =
        deck.recurrences.missingPartsTop.length > 0
          ? deck.recurrences.missingPartsTop
              .slice(0, 9)
              .map((p) => [p.partName, p.machineModel || "-", String(p.count)])
          : deck.recurrences.byMachine
              .slice(0, 9)
              .map((m) => [m.machineModel, m.topProblem, String(m.count)]);

      drawTable(page, ctx, {
        x: MARGIN_X + 444,
        topY: 400,
        columns: [
          {
            label:
              deck.recurrences.missingPartsTop.length > 0
                ? "Peça/Insumo Faltante"
                : "Máquina / Modelo",
            width: 205,
          },
          {
            label: deck.recurrences.missingPartsTop.length > 0 ? "Máquina" : "Principal Motivo",
            width: 145,
          },
          { label: "Qtd", width: 70, align: "right" },
        ],
        rows: rightRows,
        rowHeight: 30,
      });
    } else {
      drawTable(page, ctx, {
        x: MARGIN_X,
        topY: 400,
        columns: [
          { label: "Categoria de Recorrência", width: 540 },
          { label: "Registros", width: 160, align: "right" },
          { label: "Participação", width: 164, align: "right" },
        ],
        rows:
          deck.recurrences.byCategory.length > 0
            ? deck.recurrences.byCategory
                .slice(0, 10)
                .map((c) => [c.label, String(c.count), `${c.sharePct}%`])
            : [["Nenhuma recorrência classificada neste período", "0", "-"]],
        rowHeight: 30,
      });
    }
  }

  // Slide 06 — Destaques do Período
  if (deck.highlights.length > 0) {
    const page = createSlide(
      ctx,
      "Destaques do período",
      "Reconhecimento por volume, qualidade (NPS IA) e velocidade de atendimento.",
    );
    const count = Math.min(3, deck.highlights.length);
    const cardW = (SLIDE_W - MARGIN_X * 2 - (count - 1) * 16) / count;

    deck.highlights.slice(0, 3).forEach((h, idx) => {
      const bx = MARGIN_X + idx * (cardW + 16);
      const by = 120;
      const bh = 270;
      page.drawRectangle({
        x: bx,
        y: by,
        width: cardW,
        height: bh,
        color: COLOR_CARD_BG,
        borderColor: COLOR_BORDER,
        borderWidth: 1,
      });
      page.drawRectangle({
        x: bx,
        y: by + bh - 5,
        width: cardW,
        height: 5,
        color: ctx.accent,
      });
      page.drawText(safeWinAnsi(h.title.toUpperCase()), {
        x: bx + 18,
        y: by + bh - 34,
        size: 10,
        font: ctx.fontBold,
        color: ctx.accent,
      });
      page.drawText(truncateText(h.operatorName, ctx.fontBold, 20, cardW - 36), {
        x: bx + 18,
        y: by + bh - 68,
        size: 20,
        font: ctx.fontBold,
        color: COLOR_TITLE,
      });
      const lines = wrapLines(h.detail, ctx.fontRegular, 13, cardW - 36, 7);
      lines.forEach((line, lIdx) => {
        page.drawText(line, {
          x: bx + 18,
          y: by + bh - 104 - lIdx * 20,
          size: 13,
          font: ctx.fontRegular,
          color: COLOR_MUTED,
        });
      });
    });
  }

  // Slides 07..N — 1 Slide Individual One-on-One para cada Operador da equipe
  for (const op of deck.operators.slice(0, 14)) {
    drawOperatorOneOnOneSlide(ctx, op, deck.periodLabel);
  }

  // Slides de Casos Críticos / Outliers (paginação automática a cada 9 linhas)
  if (deck.criticalCases.length > 0) {
    const pageSize = 9;
    for (let offset = 0; offset < deck.criticalCases.length; offset += pageSize) {
      const slice = deck.criticalCases.slice(offset, offset + pageSize);
      const isCont = offset > 0;
      const page = createSlide(
        ctx,
        "Casos críticos e durações prolongadas",
        isCont
          ? "Continuação da relação para conferência da liderança."
          : "Atendimentos acima de 24h ou detratores NPS para acompanhamento.",
      );
      drawTable(page, ctx, {
        x: MARGIN_X,
        topY: 404,
        columns: [
          { label: "Operador", width: 190 },
          { label: "Cliente", width: 220 },
          { label: "Categoria", width: 184 },
          { label: "Máquina", width: 110 },
          { label: "Motivo / Duração", width: 160, align: "right" },
        ],
        rows: slice.map((c) => [
          c.operatorName,
          c.contactName,
          c.categoryLabel,
          c.machineModel || "-",
          c.reasonLabel,
        ]),
        rowHeight: 30,
      });
    }
  }

  // Penúltimo Slide — Prioridades para o Próximo Ciclo
  {
    const page = createSlide(
      ctx,
      "Prioridades para o próximo ciclo",
      "Frentes de acompanhamento contínuo pela liderança.",
    );
    const items = deck.cyclePriorities.slice(0, 3);
    const boxW = (SLIDE_W - MARGIN_X * 2 - 28) / 3;
    items.forEach((p, idx) => {
      const bx = MARGIN_X + idx * (boxW + 14);
      const by = 115;
      const bh = 275;
      page.drawRectangle({
        x: bx,
        y: by,
        width: boxW,
        height: bh,
        color: COLOR_CARD_BG,
        borderColor: COLOR_BORDER,
        borderWidth: 1,
      });
      page.drawRectangle({
        x: bx,
        y: by + bh - 5,
        width: boxW,
        height: 5,
        color: ctx.accent,
      });
      page.drawText(`0${idx + 1}`, {
        x: bx + 18,
        y: by + bh - 36,
        size: 16,
        font: ctx.fontBold,
        color: ctx.accent,
      });
      const titleLines = wrapLines(p.title, ctx.fontBold, 15, boxW - 36, 2);
      titleLines.forEach((tl, ti) => {
        page.drawText(tl, {
          x: bx + 18,
          y: by + bh - 64 - ti * 20,
          size: 15,
          font: ctx.fontBold,
          color: COLOR_TITLE,
        });
      });
      const detLines = wrapLines(p.detail, ctx.fontRegular, 12, boxW - 36, 8);
      detLines.forEach((dl, di) => {
        page.drawText(dl, {
          x: bx + 18,
          y: by + bh - 114 - di * 18,
          size: 12,
          font: ctx.fontRegular,
          color: COLOR_MUTED,
        });
      });
    });
  }

  // Último Slide — Critérios de Leitura / Metodologia
  {
    const page = createSlide(
      ctx,
      "Critérios de leitura",
      `Metodologia aplicada ao fechamento · ${deck.periodLabel}`,
    );
    drawMethodologyBlocks(page, ctx, deck);
  }

  return doc.save();
}

function drawMethodologyBlocks(page: PDFPage, ctx: SlideCtx, deck: OneOnOneDeckPayload) {
  const blocks = [
    { title: "Recorte e volume", text: deck.methodology.scopeNote },
    { title: "Cálculo de tempos e mediana", text: deck.methodology.timingNote },
    { title: "Qualidade, NPS IA e fontes", text: deck.methodology.qualityNote },
  ];
  const boxW = (SLIDE_W - MARGIN_X * 2 - 28) / 3;
  blocks.forEach((b, idx) => {
    const bx = MARGIN_X + idx * (boxW + 14);
    const by = 120;
    const bh = 265;
    page.drawRectangle({
      x: bx,
      y: by,
      width: boxW,
      height: bh,
      color: COLOR_CARD_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 1,
    });
    page.drawText(safeWinAnsi(b.title), {
      x: bx + 18,
      y: by + bh - 34,
      size: 14,
      font: ctx.fontBold,
      color: COLOR_TITLE,
    });
    const lines = wrapLines(b.text, ctx.fontRegular, 12, boxW - 36, 10);
    lines.forEach((line, lIdx) => {
      page.drawText(line, {
        x: bx + 18,
        y: by + bh - 62 - lIdx * 18,
        size: 12,
        font: ctx.fontRegular,
        color: COLOR_MUTED,
      });
    });
  });
}
