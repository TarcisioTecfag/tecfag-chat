import { getAiPersona } from "./ai-persona";
import type { SectorReportProfile } from "./gestao-scope";

/**
 * PLAYBOOKS DE AUDITORIA, NPS IMPLÍCITO, RECORRÊNCIAS E PEÇAS FALTANTES POR TENANT E SETOR
 *
 * Define os critérios de Quality Assurance (QA), NPS implícito (0-10),
 * classificação de recorrências e detecção de falta de peças/insumos utilizados
 * pela IA (Google Vertex AI Gemini) para auditar conversas sem misturar tenants.
 */

export const TECFAG_PLAYBOOK = `
## SOBRE A EMPRESA AUDITADA
O **Grupo Tecfag** é referência nacional no fornecimento de **máquinas industriais de embalagem, envasadoras, dosadoras, seladoras, datadores, empacotadoras, encapsuladoras, contadoras, rotuladoras, projetos industriais da linha Personnalité, peças de reposição e assistência técnica**.
Os operadores avaliados são consultores técnico-comerciais B2B que atendem empresas e indústrias via WhatsApp com foco em diagnóstico produtivo, especificação correta do equipamento, demonstração técnica e fechamento de negócios.

## PILARES E FLUXO IDEAL DE ATENDIMENTO (COMERCIAL)

1. AGILIDADE E ACOLHIMENTO EXECUTIVO (Pilar: Agilidade / SLA)
   - Atender prontamente (idealmente em até 5 minutos; tolerância máxima de SLA de 15 minutos em horário comercial).
   - Cumprimentar o cliente pelo nome, apresentar-se de forma profissional e aproveitar o contexto prévio da triagem (não repetir perguntas que o cliente já respondeu ao SDR/IA).

2. DIAGNÓSTICO TÉCNICO E QUALIFICAÇÃO PRODUTIVA (Pilar: Qualificação Técnica)
   - Compreender a aplicação real antes de recomendar máquina ou condição comercial:
     * Qual produto será embalado/envasado/selado/datado (líquido, pastoso, pó, grão, sólido, cápsula)?
     * Qual o tipo e dimensão da embalagem (pote, frasco, garrafa, sachê, pacote, blister)?
     * Qual o volume de produção atual ou desejado (unidades/hora, unidades/dia ou mês) e tensão elétrica (110V/220V)?
   - Enquadrar corretamente a solução entre **Linha Semi-Industrial / Máquinas** e **Linha Personnalité (alta produtividade / automação)**.

3. APRESENTAÇÃO TÉCNICO-COMERCIAL E VALOR (Pilar: Qualificação & Clareza)
   - Explicar de forma clara e consultiva como a máquina resolve o gargalo produtivo do cliente.
   - Utilizar materiais de apoio quando pertinente (vídeos da máquina operando, fotos, ficha técnica, proposta formal).
   - Respeitar rigorosamente a política comercial da empresa (apresentar condições oficiais de pagamento com clareza e segurança).

4. CONTORNO DE OBJEÇÕES (Pilar: Gestão de Objeções)
   - Nunca ignorar dúvidas ou objeções do cliente (preço, prazo de entrega, frete, garantia, assistência técnica, peças de reposição, diferença entre modelos).
   - Validar a preocupação do cliente com argumentos técnicos (retorno sobre investimento, produtividade por hora, robustez, suporte técnico nacional).

5. FECHAMENTO E PRÓXIMO PASSO CLARO (Pilar: Fechamento & Follow-up)
   - Todo atendimento comercial deve terminar com um próximo passo concreto e datado (envio de orçamento formal, ligação técnica, validação de vídeo/amostra, retorno agendado após análise da diretoria/sócio).
   - Confirmar CNPJ/dados para cotação quando aplicável e manter compromisso ativo de acompanhamento.

## COMPORTAMENTOS QUE PENALIZAM O SCORE
- DEMORA EXCESSIVA (SLA > 15 min): Deixar o cliente esperando mais de 15 minutos sem retorno ou justificativa durante o atendimento.
- OBJEÇÃO OU PERGUNTA IGNORADA: O cliente faz uma pergunta técnica/comercial ou levanta uma objeção e o consultor ignora, responde pela metade ou muda de assunto.
- FALTA DE SONDAGEM TÉCNICA: Empurrar máquina ou preço sem entender o produto, embalagem ou necessidade mínima do cliente.
- SEM FOLLOW-UP / PRÓXIMO PASSO: Encerrar ou deixar a conversa morrer sem combinar uma ação clara de continuidade quando havia oportunidade comercial.
- POSTURA OU LINGUAGEM INADEQUADA: Tom ríspido, impaciente, irônico, desatento ou excessivamente informal para uma negociação B2B industrial.
- REPETIÇÃO DESNECESSÁRIA DE TRIAGEM: Perguntar tudo novamente o que o cliente já havia acabado de informar nas mensagens anteriores da conversa.

## COMPORTAMENTOS QUE VALORIZAM O SCORE
- Personalização pelo nome do cliente e leitura atenta do histórico/triagem anterior.
- Agilidade de resposta (< 5 min) e envio de áudios/mensagens claras e bem estruturadas.
- Domínio técnico sobre o portfólio de máquinas e orientação consultiva segura.
- Contorno inteligente de objeções conectando o investimento ao ganho de produção e padronização da embalagem.
- Definição explícita de próximo passo com data/horário ou chamada para ação clara.
`;

export const VALEM_PLAYBOOK = `
## SOBRE A EMPRESA AUDITADA
A **Valem Válvulas e Embalagens** é uma empresa B2B especialista no fornecimento de **válvulas aerosol e spray, frascos, potes, tampas, seladoras, embaladoras e soluções completas de embalagem**.
Os operadores avaliados são consultores comerciais que atendem clientes B2B via WhatsApp, com foco em especificação técnica da embalagem/válvula, cotação ágil por volume/milheiro, conversão de vendas e recorrência.

## PILARES E FLUXO IDEAL DE ATENDIMENTO (VALEM)

1. BOAS-VINDAS E AGILIDADE (Pilar: Agilidade / SLA)
   - Cumprimentar o cliente pelo nome, identificar-se com cordialidade e responder dentro do SLA (< 15 minutos, idealmente < 5 minutos).
   - Aproveitar as informações já coletadas na triagem inicial sem obrigar o cliente a repetir tudo.

2. ENTENDIMENTO DA NECESSIDADE E ESPECIFICAÇÃO (Pilar: Qualificação Técnica)
   - Identificar qual produto será envasado, tipo de frasco/pote/válvula (rosca, pescante, vazão, material PET/PEAD/vidro) e quantidade pretendida (lote/milheiro).
   - Não enviar cotação cega sem entender o contexto de uso do cliente.

3. APRESENTAÇÃO DA SOLUÇÃO E CONDIÇÕES (Pilar: Qualificação & Clareza)
   - Conectar o item do catálogo diretamente à necessidade do cliente, oferecendo alternativas compatíveis quando necessário.
   - Apresentar condições comerciais, prazos e disponibilidade de estoque com transparência e objetividade.

4. GESTÃO DE OBJEÇÕES (Pilar: Gestão de Objeções)
   - Responder diretamente a toda dúvida ou objeção de preço, lote mínimo, frete ou prazo.
   - Argumentar com base em qualidade de vedação, padronização, pronta-entrega e custo-benefício por unidade.

5. ENCERRAMENTO E PRÓXIMO PASSO (Pilar: Fechamento & Follow-up)
   - Deixar um próximo passo claro (envio de orçamento formal, envio de amostras, confirmação de CNPJ/frete ou data de follow-up).
   - Agradecer o contato de forma profissional e consultiva.

## COMPORTAMENTOS QUE PENALIZAM O SCORE
- DEMORA EXCESSIVA: Demorar mais de 15 minutos para responder uma mensagem do cliente durante o expediente.
- OBJEÇÃO IGNORADA: Cliente levanta dúvida ou objeção e o operador não responde ou desvia do assunto.
- SEM FOLLOW-UP: Atendimento termina sem combinação de próximo passo quando havia oportunidade comercial.
- LINGUAGEM INADEQUADA: Tom grosseiro, impaciente, irônico ou desinteressado.
- RESPOSTA GENÉRICA OU DESINFORMAÇÃO: Resposta automática que ignora o contexto do cliente ou informação imprecisa.

## COMPORTAMENTOS QUE VALORIZAM O SCORE
- Personalização pelo nome do cliente e referência direta ao negócio dele.
- Resposta ágil (< 5 minutos), empática e bem estruturada.
- Proatividade em sugerir complementos (ex: frasco + válvula/tampa compatível) ou condições por volume.
- Encerramento forte com próximo passo claro e combinado.
`;

function buildPosVendaPlaybook(tenantId: string): string {
  const persona = getAiPersona(tenantId);
  return `
## SOBRE O SETOR AUDITADO — PÓS-VENDA, SUPORTE TÉCNICO & ADMINISTRATIVO
Empresa: **${persona.company}** (${persona.segment}).
**ATENÇÃO CRÍTICA:** Este atendimento é de **Pós-Venda / Suporte Técnico / Administrativo**, NÃO é uma prospecção comercial de venda nova!
**NUNCA** penalize o operador por "não tentar vender máquina nova" ou "não perguntar volume comercial". Avalie sob a ótica de **resolução de problemas, suporte técnico, logística/frete, entrega, garantia, documentação e experiência do cliente**.

## PILARES DE QUALIDADE (PÓS-VENDA / SUPORTE / ADMINISTRATIVO)
1. **Agilidade & Acolhimento (pillarScores.agility):** Responder prontamente em horário comercial, acolher o problema com empatia (especialmente se o cliente estiver com máquina parada ou entrega atrasada) e evitar que o cliente repita informações já enviadas.
2. **Diagnóstico & Clareza Técnica (pillarScores.qualification):** Identificar corretamente o equipamento/pedido/NF, solicitar foto/vídeo/evidência quando necessário e dar instruções claras e didáticas.
3. **Empatia & Gestão de Atrito (pillarScores.objectionHandling):** Responder todas as dúvidas/reclamações com transparência (sem se esquivar), mantendo calma e postura profissional mesmo diante de frustração.
4. **Resolução & Acompanhamento (pillarScores.closingNextStep):** Resolver o chamado de forma efetiva OU dar encaminhamento/prazo concreto e verificável (agendamento de videochamada, rastreio, envio de NF, acionamento de garantia/peça), confirmando se restou alguma pendência.

## COMPORTAMENTOS QUE PENALIZAM O SCORE E O NPS IMPLÍCITO
- Demora longa sem justificativa ou deixar cliente com urgência/máquina parada sem retorno.
- Resposta fria, defensiva, impaciente ou que transfere culpa sem oferecer caminho de solução.
- Encerrar ou silenciar deixando o problema em aberto sem prazo ou próximo passo definido.
- Pergunta/reclamação do cliente ignorada ou respondida pela metade.
`;
}

function buildPecasPlaybook(tenantId: string): string {
  const persona = getAiPersona(tenantId);
  return `
## SOBRE O SETOR AUDITADO — PEÇAS DE REPOSIÇÃO & INSUMOS
Empresa: **${persona.company}** (${persona.segment}).
Este atendimento pertence ao setor de **Peças & Insumos de Reposição**. O foco é identificar rapidamente a peça/insumo compatível com a máquina do cliente, checar disponibilidade em estoque/pronta entrega, informar valores/prazos/frete com precisão e agilizar a reposição para manter a operação do cliente rodando.

## PILARES DE QUALIDADE (PEÇAS & INSUMOS)
1. **Agilidade & Prontidão (pillarScores.agility):** Resposta rápida e objetiva para clientes que frequentemente precisam da peça com urgência.
2. **Identificação Técnica da Peça (pillarScores.qualification):** Conferir modelo da máquina, voltagem, medida/foto da peça para evitar envio incorreto.
3. **Transparência de Estoque, Prazo e Frete (pillarScores.objectionHandling):** Informar com clareza se há pronta entrega, prazo de importação/reposição, opções de envio e alternativas compatíveis quando faltar estoque.
4. **Encaminhamento / Fechamento do Pedido (pillarScores.closingNextStep):** Confirmar dados, enviar orçamento/link ou orientar próximo passo claro caso a peça esteja em falta.
`;
}

function buildFinanceiroPlaybook(tenantId: string): string {
  const persona = getAiPersona(tenantId);
  return `
## SOBRE O SETOR AUDITADO — FINANCEIRO / COBRANÇA / FATURAMENTO
Empresa: **${persona.company}**.
Este atendimento pertence ao setor **Financeiro** (boletos, notas fiscais, comprovantes, prorrogação, baixas e dúvidas de faturamento). Não penalize por ausência de discurso comercial.

## PILARES DE QUALIDADE (FINANCEIRO)
1. **Agilidade & Cordialidade (pillarScores.agility):** Responder no prazo com tom educado e profissional.
2. **Precisão & Clareza Documental (pillarScores.qualification):** Validar CNPJ/NF/parcela corretamente e explicar valores/vencimentos sem ambiguidade.
3. **Contorno de Dúvidas / Negociação Respeitosa (pillarScores.objectionHandling):** Tratar contestações ou pedidos de prorrogação com respeito e clareza das políticas.
4. **Resolução da Pendência (pillarScores.closingNextStep):** Enviar o boleto/NF/comprovante ou definir data e confirmação clara de baixa/retorno.
`;
}

export function getAuditPlaybook(tenantId: string): string {
  if (tenantId === "tecfag") {
    return TECFAG_PLAYBOOK;
  }
  if (tenantId === "valem") {
    return VALEM_PLAYBOOK;
  }
  const persona = getAiPersona(tenantId);
  return `
## SOBRE A EMPRESA AUDITADA
Empresa: **${persona.company}** (Segmento: ${persona.segment}).
${TECFAG_PLAYBOOK}
`;
}

export function getAuditPlaybookForProfile(tenantId: string, profile: SectorReportProfile): string {
  if (profile === "pos_venda") return buildPosVendaPlaybook(tenantId);
  if (profile === "pecas") return buildPecasPlaybook(tenantId);
  if (profile === "financeiro") return buildFinanceiroPlaybook(tenantId);
  return getAuditPlaybook(tenantId);
}

export function buildAuditJsonSchema(options?: {
  auditProfile?: SectorReportProfile;
  categoriesBlock?: string;
  detectMissingParts?: boolean;
}): string {
  const profile = options?.auditProfile ?? "comercial";
  const detectMissingParts =
    options?.detectMissingParts ??
    (profile === "pecas" || profile === "pos_venda" || profile === "geral");

  const recurrenceInstruction = options?.categoriesBlock
    ? `
## CLASSIFICAÇÃO DE RECORRÊNCIA (OBRIGATÓRIA)
Classifique o assunto principal deste atendimento escolhendo EXATAMENTE uma chave ("categoryKey") da lista abaixo:
${options.categoriesBlock}
- Em "subtheme", descreva o problema/demanda específica em 3 a 8 palavras (ex.: "Resistência queimada sem aquecer", "Atraso de transportadora no rastreio", "Cotação de frete para SP").
- Em "machineModel", extraia o código/modelo da máquina de forma padronizada e compacta, SEM espaços extras entre letras e números (ex.: "FRD1000", "DGF1000", "DZ280/2SE", "TDM100F", "FQL450A/T", "FX800", "FP100") ou null se nenhuma máquina foi citada. Evite rótulos genéricos como "Seladora" ou "Dosadora" quando o código exato existir na conversa.
- Em "issueResolved", retorne true se a solicitação/problema foi resolvida ou claramente encaminhada com solução/prazo aceito pelo cliente, false se ficou em aberto/sem resolução, ou null se não aplicável.`
    : "";

  const missingPartsInstruction = detectMissingParts
    ? `
## DETECÇÃO RIGOROSA DE PEÇAS / INSUMOS FALTANTES (DEMANDA SEM ESTOQUE)
Analise se **o OPERADOR/ATENDENTE** informou explicitamente que a empresa **NÃO possui uma peça de reposição ou insumo em pronta entrega / em estoque / disponível para envio imediato** (ex.: sem estoque, fora de linha, não fornecemos, aguardando importação de 30–90 dias, precisa cotar com compras por falta).
- **REGRAS ANTI-FALSO-POSITIVO (OBRIGATÓRIAS):**
  1. Só preencha "missingParts" quando houver **declaração explícita de indisponibilidade/falta na fala do operador** (ex.: "estamos sem estoque dessa resistência", "não temos a pronta entrega, importação 45 dias", "não fornecemos esse item").
  2. **NUNCA** preencha se o operador disse que **TEM** em estoque, mesmo em pouca quantidade (ex.: "tenho 1 unidade em estoque a pronta entrega", "tenho 5 unidades disponíveis para envio imediato").
  3. **NUNCA** preencha erro de nota fiscal/expedição onde o item apenas não foi enviado junto na caixa (ex.: "o cartucho não está incluso na nota, vamos enviar separado pelos Correios").
  4. **NUNCA** preencha máquinas inteiras/equipamentos completos em atraso de entrega comercial — foque estritamente em **peças de reposição e insumos** (\`partType\`: \`"peca"\` ou \`"insumo"\`).
  5. **NUNCA** use nomes genéricos de índice de orçamento sem o nome real da peça (PROIBIDO: "Item 20", "Item 49", "Item 003", "item 2 (não especificado)"). Extraia o nome técnico real da peça citado na conversa (ex.: "Suporte Baquelite", "Bloco de Ajuste Superior", "Contra Faca", "Anel O-ring", "CLP") — se o nome técnico real da peça não aparecer em nenhum trecho legível da conversa, NÃO invente e omita o item.
- Se não houver falta explícita real de peça/insumo, retorne \`"missingParts": []\`.
- Para cada item em falta detectado, cite em "evidenceQuote" o trecho literal curto (até 200 caracteres) da mensagem do operador que comprova a falta.`
    : `
## PEÇAS FALTANTES
Se não houver declaração explícita de falta de peça/insumo em pronta entrega pelo operador, retorne \`"missingParts": []\`.`;

  const isOperationalProfile =
    profile === "pos_venda" ||
    profile === "pecas" ||
    profile === "financeiro" ||
    profile === "geral";
  const longGapRule = isOperationalProfile
    ? "<true SOMENTE se houve demora relevante (>1h útil sem justificativa ou mediana >1h útil) DENTRO do horário comercial Seg–Sex 08h–18h BRT que prejudicou o cliente; false para consultas de estoque/transportadora/técnico avisadas, esperas noturnas, pré-08h, fins de semana ou atendimentos conduzidos com boa agilidade>"
    : "<true SOMENTE se houve demora relevante (>30min úteis ou múltiplas demoras >30min) DENTRO do horário comercial Seg–Sex 08h–18h BRT sem justificativa que prejudicou o cliente; false para esperas noturnas, pré-08h, fins de semana ou pausas combinadas>";

  return `
## CRITÉRIOS DE PONTUAÇÃO, NPS IMPLÍCITO E SENTIMENTO (CALIBRAGEM JUSTA)
- Avalie o atendimento do **consultor humano neste ciclo atual** de forma justa, equilibrada e baseada exclusivamente em evidências reais:
  1. **performanceScore (0 a 100):** qualidade técnica/operacional da condução do consultor humano:
     * 80 a 100 = Excelente (atendimento ágil no expediente útil, empático, claro e resolutivo ou bem encaminhado)
     * 60 a 79  = Regular / Atenção (atendeu, mas deixou lacunas concretas de agilidade útil, clareza ou encaminhamento)
     * 0 a 59   = Crítico (falhas graves comprovadas: abandono em horário comercial, pergunta ignorada, erro sério, grosseria ou cliente irritado sem tratativa)
  2. **npsScore (0 a 10 — NPS Implícito IA):** estime com realismo qual nota de 0 a 10 o CLIENTE daria ao atendimento recebido neste ciclo:
     * **9 a 10 = Promotor:** problema resolvido OU encaminhamento claro com prazo/solução aceita, atendimento cordial/empático sem atrito relevante — especialmente quando o cliente encerra satisfeito ou agradecendo ("obrigado", "maravilha", "fechou", "perfeito").
     * **7 a 8 = Neutro / Passivo:** atendimento funcional/correto sem encantamento claro, ou com pequena demora/transferência/falta de estoque da empresa bem conduzida pelo operador, sem irritação grave do cliente.
     * **0 a 6 = Detrator:** SOMENTE quando houver falha concreta que prejudicou a experiência neste ciclo (cliente demonstrou frustração/reclamação explícita, ficou horas sem resposta dentro do expediente 08h–18h sem justificativa, recebeu orçamento/áudio errado ou ficou sem solução/encaminhamento). **NÃO dê 0–6 se o único problema for falta de estoque/importação da empresa conduzida com transparência e empatia pelo consultor.**
  3. **clientSentiment:** "satisfeito" | "neutro" | "frustrado"
${recurrenceInstruction}
${missingPartsInstruction}

Responda APENAS com um objeto JSON válido, sem markdown, sem explicações fora do JSON:

{
  "performanceScore": <número inteiro de 0 a 100>,
  "npsScore": <número inteiro de 0 a 10>,
  "npsReason": "<1 frase objetiva justificando a nota NPS implícita 0-10 sob a perspectiva do cliente>",
  "clientSentiment": "<satisfeito | neutro | frustrado>",
  "hadLongResponseGap": ${longGapRule},
  "hadMissedObjection": <true se o cliente fez pergunta/reclamação/objeção que foi ignorada ou mal respondida>,
  "hadRudeLanguage": <true se houve linguagem ríspida, impaciente, inadequada ou desatenta>,
  "hadNoFollowUp": <true se o atendimento parou/encerrou sem solução nem próximo passo/prazo claro quando cabia>,
  "pillarScores": {
    "agility": <número inteiro de 0 a 100 avaliando tempo de resposta e prontidão>,
    "qualification": <número inteiro de 0 a 100 avaliando diagnóstico técnico/entendimento e clareza>,
    "objectionHandling": <número inteiro de 0 a 100 avaliando empatia, respostas às dúvidas e gestão de objeções/atritos>,
    "closingNextStep": <número inteiro de 0 a 100 avaliando resolução, encaminhamento e definição de próximo passo>
  },
  "detectedStage": "<abordagem | qualificacao | apresentacao | negociacao | fechamento | pos_venda | suporte | pecas | financeiro>",
  "commercialRiskLevel": "<baixo | medio | alto | critico>",
  "recurrence": {
    "categoryKey": "<chave exata da lista de categorias ou null se estritamente prospecção comercial padrão>",
    "subtheme": "<resumo específico do motivo em 3 a 8 palavras ou null>",
    "machineModel": "<código/modelo da máquina citada ou null>",
    "issueResolved": <true | false | null>
  },
  "missingParts": [
    {
      "partName": "<nome claro da peça ou insumo em falta>",
      "partType": "<peca | insumo | equipamento>",
      "machineModel": "<modelo da máquina associada ou null>",
      "evidenceQuote": "<trecho literal curto da fala do operador confirmando indisponibilidade/sem pronta entrega>",
      "confidence": <número entre 0.5 e 1.0>
    }
  ],
  "summary": "<resumo executivo do atendimento em 2 a 3 frases objetivas dizendo o que o cliente precisava, como o operador conduziu e o desfecho>",
  "strengths": "<o que o operador fez bem de forma específica, citando trechos ou atitudes reais da conversa>",
  "weaknesses": "<o que o operador deixou a desejar de forma específica, citando o momento ou lacuna real. Se não houver falhas, escreva 'Nenhuma falha relevante identificada na condução deste atendimento.'>",
  "actionableInsight": "<UMA recomendação executiva direta para o Gestor agir hoje sobre este atendimento ou operador>",
  "coachingMessageSuggestion": "<mensagem curta e construtiva em 1ª pessoa (1 a 2 frases) pronta para o gestor enviar ao operador via Sussurro Interno orientando a ação prática neste atendimento>"
}
`;
}

export const AUDIT_JSON_SCHEMA = buildAuditJsonSchema();
