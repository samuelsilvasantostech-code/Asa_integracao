import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { usuarioDaSessao } from "../admin-acesso.js";
import { config, problemaDeConfig } from "../config.js";
import { CAMPOS, lerConfig, MAX_PARAMETROS, previaConfirmacao, TEXTOS_PADRAO } from "../confirmacao.js";
import { pool } from "../db.js";
import { FORMAS, lerFinanceiro } from "../financeiro.js";
import { disparoUrlValida, idTenantValido, lerDadosTenant, type CampoTenant } from "../implantacao.js";
import { Limite } from "../limite.js";
import { perfilErp } from "../tenant-auth.js";
import { usuariosAdmin } from "./acesso.js";
import { conectoresAdmin } from "./conectores.js";
import { usoAdmin } from "./uso.js";
import { gravarCredencial } from "./tenant.js";
import { decifrar } from "../crypto.js";
import { chamarAsaBruto, type CredencialAsa } from "../erp/asa/cliente.js";
import * as NAsa from "../erp/asa/normalizar.js";
import { hojeEm } from "../confirmacao.js";
import { filtrarLivres, horaEm, ocupaHorario } from "./consulta.js";

const hash = (valor: string) => createHash("sha256").update(valor).digest("hex");

export function adminAutorizado(req: FastifyRequest): boolean {
  const recebida = req.headers["x-admin-key"];
  // Chave curta demais conta como ausente: o /admin fica fechado (ver problemaDeConfig).
  if (!config.adminKey || problemaDeConfig(config) || typeof recebida !== "string") return false;
  const a = Buffer.from(hash(recebida));
  const b = Buffer.from(hash(config.adminKey));
  return timingSafeEqual(a, b);
}

// Violação do índice único tenants_instalacao (mesma instalação da Kentro em dois tenants).
const instalacaoRepetida = (err: unknown) => (err as { code?: string })?.code === "23505";

// Corpo {config: {...}} das telas de configuração. null se não vier um objeto.
const configDoCorpo = (corpo: unknown) => {
  const c = corpo && typeof corpo === "object" ? (corpo as { config?: unknown }).config : undefined;
  return c && typeof c === "object" ? c : null;
};

// Cadastro de clientes pela implantação (página /implantacao ou curl). As chaves são devolvidas uma única
// vez; o banco guarda só o hash.
// Admin key errada repetida do mesmo IP: depois de 20 em 10 minutos, 429 antes de conferir a chave. Só aqui:
// o /admin é aberto direto pelo navegador da implantação. As chaves das clínicas chegam pelo proxy da Kentro
// (mesmo IP para todas), e um bloqueio por IP ali derrubaria clínicas inteiras por causa de uma chave velha.
// Só com TRUST_PROXY: sem ele, req.ip é o proxy do Doca.
const falhasPorIp = new Limite(20, 10 * 60 * 1000);

export async function adminRoutes(app: FastifyInstance) {
  // O hook fica preso a este plugin (sem fastify-plugin), então vale só nas rotas daqui. Não filtrar por
  // req.url: ela chega crua (/%61dmin/...) e o roteador decodifica, o que abria as rotas sem chave.
  app.addHook("onRequest", async (req, reply) => {
    if (config.trustProxy && falhasPorIp.excedido(req.ip)) return reply.code(429).send({ erro: "MUITAS_TENTATIVAS" });
    // Entra quem tem sessão (usuário e senha) ou a ADMIN_KEY. Sem chave enviada e sem sessão não conta como
    // tentativa errada: é só a tela abrindo sem login.
    const usuario = adminAutorizado(req) ? null : await usuarioDaSessao(req).catch(() => null);
    if (usuario) (req as { usuarioAdmin?: unknown }).usuarioAdmin = usuario;
    else if (!adminAutorizado(req)) {
      if (config.trustProxy && req.headers["x-admin-key"] !== undefined) falhasPorIp.registrar(req.ip);
      return reply.code(401).send({ erro: "NAO_AUTORIZADO" });
    }
    const id = (req.params as { id?: unknown } | undefined)?.id;
    if (id !== undefined && !idTenantValido(id)) return reply.code(400).send({ erro: "ID_INVALIDO" });
    if (!pool) return reply.code(503).send({ erro: "BANCO_NAO_CONFIGURADO" });
  });

  // Lista para a página de implantação: vínculo, estado da credencial, uso e configurações. Sem hash nem segredo.
  app.get("/admin/tenants", async () => {
    const { rows } = await pool!.query(
      `SELECT id, nome, ativo, erp, asa_credencial_cifrada IS NOT NULL AS tem_credencial, criado_em,
              kentro_instancia, kentro_instalacao_id, asa_instituicao_id, implantado_por, credencial_gravada_em,
              credencial_origem, ultimo_uso_em, desligado_em, observacao,
              chave_automacao_hash IS NOT NULL AS tem_chave_automacao, disparo_url IS NOT NULL AS tem_disparo,
              disparo_url, confirmacao, financeiro, sistema_nome, sistema_artigo, erp_capacidades, erp_testado_em, copilot
       FROM tenants ORDER BY criado_em`,
    );
    return {
      tenants: rows.map((t) => ({ ...t, confirmacao: lerConfig(t.confirmacao), financeiro: lerFinanceiro(t.financeiro) })),
      // O que a página precisa para montar os formulários de confirmação e financeiro.
      opcoes: { campos: CAMPOS, max_parametros: MAX_PARAMETROS, textos_padrao: TEXTOS_PADRAO, formas: FORMAS },
    };
  });

  app.post<{ Body: Record<string, unknown> }>("/admin/tenants", async (req, reply) => {
    const r = lerDadosTenant(req.body, ["nome", "kentro_instancia", "asa_instituicao_id", "implantado_por"]);
    if (!r.ok) return reply.code(400).send({ erro: r.erro === "NADA_PARA_ALTERAR" ? "NOME_OBRIGATORIO" : r.erro });
    const c = r.campos;
    if (!c.nome) return reply.code(400).send({ erro: "NOME_OBRIGATORIO" });
    const chave = "clinfy_" + randomBytes(24).toString("base64url");
    const { rows } = await pool!.query<{ id: string }>(
      `INSERT INTO tenants (nome, chave_instalacao_hash, kentro_instancia, asa_instituicao_id, implantado_por)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [c.nome, hash(chave), c.kentro_instancia ?? null, c.asa_instituicao_id ?? null, c.implantado_por ?? (req as { usuarioAdmin?: { nome: string } }).usuarioAdmin?.nome ?? null],
    );
    req.log.info({ tenant: rows[0].id, implantado_por: c.implantado_por }, "implantação: cliente criado");
    return reply.code(201).send({ id: rows[0].id, nome: c.nome, chave_instalacao: chave });
  });

  // Vínculo com a Kentro e a Asa, observação, nome e ativo. Só os campos enviados mudam; "" ou null limpa.
  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>("/admin/tenants/:id", async (req, reply) => {
    const r = lerDadosTenant(req.body, ["nome", "ativo", "kentro_instancia", "kentro_instalacao_id", "asa_instituicao_id", "observacao", "sistema_nome", "sistema_artigo", "copilot"]);
    if (!r.ok) return reply.code(400).send({ erro: r.erro });
    // As colunas vêm da lista fixa de lerDadosTenant, nunca do corpo.
    const colunas = Object.keys(r.campos) as CampoTenant[];
    const sets = colunas.map((k, i) => `${k} = $${i + 2}`);
    // Religar um cliente desligado tira a marca de desligado (e o apagar histórico deixa de valer).
    if (r.campos.ativo === true) sets.push("desligado_em = NULL");
    try {
      const { rows } = await pool!.query(
        `UPDATE tenants SET ${sets.join(", ")}, atualizado_em = now() WHERE id = $1
         RETURNING id, nome, ativo, kentro_instancia, kentro_instalacao_id, asa_instituicao_id, observacao, desligado_em, copilot`,
        [req.params.id, ...colunas.map((k) => r.campos[k])],
      );
      if (!rows[0]) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
      req.log.info({ tenant: req.params.id, campos: colunas }, "implantação: cliente alterado");
      return rows[0];
    } catch (err) {
      if (instalacaoRepetida(err)) return reply.code(409).send({ erro: "INSTALACAO_JA_CADASTRADA" });
      throw err;
    }
  });

  // Troca o token da Asa de uma clínica (validado na Asa antes de gravar).
  app.put<{ Params: { id: string }; Body: { token?: string } }>("/admin/tenants/:id/credencial", async (req, reply) =>
    gravarCredencial(req, reply, req.params.id, req.body?.token, "implantacao"),
  );

  // Central de conectores e ligação da clínica a um sistema do catálogo (routes/conectores.ts), sob a
  // mesma chave de administrador deste plugin.
  await conectoresAdmin(app);
  usuariosAdmin(app);
  await usoAdmin(app);

  // Configuração da confirmação de véspera. Só a implantação grava (a extensão só lê, desde a 0.19.0).
  // O que vier fora do formato volta ao padrão (lerConfig, a mesma validação de sempre).
  app.put<{ Params: { id: string }; Body: { config?: unknown } }>("/admin/tenants/:id/confirmacao", async (req, reply) => {
    const bruto = configDoCorpo(req.body);
    if (!bruto) return reply.code(400).send({ erro: "DADOS_INVALIDOS" });
    const cfg = lerConfig(bruto);
    if (cfg.ativo) {
      const p = await perfilErp(req.params.id);
      if (!p) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
      if (!p.capacidades.confirmacao) return reply.code(409).send({ erro: "ERP_SEM_CONFIRMACAO" });
    }
    const { rowCount } = await pool!.query("UPDATE tenants SET confirmacao = $1, atualizado_em = now() WHERE id = $2", [cfg, req.params.id]);
    if (!rowCount) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
    req.log.info({ tenant: req.params.id, ativo: cfg.ativo, teste: cfg.teste.ativo }, "confirmação: configuração gravada pela implantação");
    return { ok: true, config: cfg };
  });

  // Prévia do que a tela está editando (sem gravar), com o nome da clínica: a implantação vê a mensagem
  // como o paciente recebe antes de salvar.
  app.post<{ Params: { id: string }; Body: { config?: unknown } }>("/admin/tenants/:id/confirmacao/previa", async (req, reply) => {
    const bruto = configDoCorpo(req.body);
    if (!bruto) return reply.code(400).send({ erro: "DADOS_INVALIDOS" });
    const { rows } = await pool!.query<{ nome: string }>("SELECT nome FROM tenants WHERE id = $1", [req.params.id]);
    if (!rows[0]) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
    return previaConfirmacao(lerConfig(bruto), rows[0].nome, new Date());
  });

  // Financeiro (lançar conta a receber no ERP; na Asa, sem volta). Só a implantação liga, e só se o ERP tem.
  app.put<{ Params: { id: string }; Body: { config?: unknown } }>("/admin/tenants/:id/financeiro", async (req, reply) => {
    const bruto = configDoCorpo(req.body);
    if (!bruto) return reply.code(400).send({ erro: "DADOS_INVALIDOS" });
    const cfg = lerFinanceiro(bruto);
    if (cfg.ativo) {
      const p = await perfilErp(req.params.id);
      if (!p) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
      if (!p.capacidades.financeiro) return reply.code(409).send({ erro: "ERP_SEM_FINANCEIRO" });
    }
    const { rowCount } = await pool!.query("UPDATE tenants SET financeiro = $1, atualizado_em = now() WHERE id = $2", [cfg, req.params.id]);
    if (!rowCount) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
    req.log.info({ tenant: req.params.id, ...cfg }, "financeiro: configuração gravada pela implantação");
    return { ok: true, config: cfg };
  });

  // Chave da automação de confirmação (só vale em /v1/confirmacao/*). Gerar de novo invalida a anterior.
  app.post<{ Params: { id: string } }>("/admin/tenants/:id/chave-automacao", async (req, reply) => {
    const chave = "asaauto_" + randomBytes(24).toString("base64url");
    const { rowCount } = await pool!.query(
      "UPDATE tenants SET chave_automacao_hash = $1, atualizado_em = now() WHERE id = $2",
      [hash(chave), req.params.id],
    );
    if (!rowCount) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
    return { id: req.params.id, chave_automacao: chave };
  });

  // Trilha da confirmação de véspera de uma clínica (sem nome nem CPF).
  app.get<{ Params: { id: string }; Querystring: { data?: string } }>("/admin/tenants/:id/confirmacoes", async (req) => {
    const { rows } = await pool!.query(
      `SELECT agendamento_id, to_char(data, 'YYYY-MM-DD') AS data, hora, estado, tentativas, resposta, erro, disparado_asa,
              enviado_em, respondido_em, atualizado_em
       FROM confirmacoes WHERE tenant_id = $1 AND ($2::date IS NULL OR data = $2::date)
       ORDER BY data DESC, hora LIMIT 500`,
      [req.params.id, req.query.data || null],
    );
    return { confirmacoes: rows };
  });

  // Últimas marcações pedidas pelo painel, com o diagnóstico das incertas (sem dados do paciente).
  app.get<{ Params: { id: string } }>("/admin/tenants/:id/agendamentos", async (req) => {
    const { rows } = await pool!.query(
      `SELECT tipo, situacao, prestador_id, to_char(data, 'YYYY-MM-DD') AS data, horario, paciente_id, agendamento_id,
              resposta->>'agendamento_id' AS numero_asa, diagnostico, criado_em, atualizado_em
       FROM agendamentos WHERE tenant_id = $1 ORDER BY criado_em DESC LIMIT 30`,
      [req.params.id],
    );
    return { agendamentos: rows };
  });

  // Diagnóstico da agenda na Asa: o que a Asa responde, cru, para um profissional num dia. Sem prestador_id,
  // lista os profissionais. Só leitura. Numa resposta boa devolve contagens, os horários livres (com os
  // campos que a Asa mandar em cada um), as consultas só como {id, hora, status} e o cruzamento entre
  // eles (o que a agenda do ClinFy esconde e por quê). Nada de paciente. Numa recusa devolve o texto,
  // que é a mensagem de erro da Asa.
  app.get<{ Params: { id: string }; Querystring: { prestador_id?: string; data?: string } }>("/admin/tenants/:id/diagnostico/asa", async (req, reply) => {
    const { rows } = await pool!.query<{ erp: string; asa_credencial_cifrada: Buffer | null }>(
      "SELECT erp, asa_credencial_cifrada FROM tenants WHERE id = $1",
      [req.params.id],
    );
    const t = rows[0];
    if (!t) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
    if (t.erp !== "asa") return reply.code(409).send({ erro: "SO_ASA" });
    if (!t.asa_credencial_cifrada) return reply.code(409).send({ erro: "CREDENCIAL_AUSENTE" });
    const cred = JSON.parse(decifrar(t.asa_credencial_cifrada)) as CredencialAsa;
    const json = (texto: string) => { try { return JSON.parse(texto); } catch { return null; } };
    const lista = (v: unknown): any[] => (Array.isArray(v) ? v : v && typeof v === "object" ? Object.values(v) : []);
    const resumo = (r: { http: number; ms: number; texto: string }, contar: (c: any) => number) => {
      const c = json(r.texto);
      const ok = r.http === 200 && c && c.status !== "error";
      return ok ? { http: r.http, ms: r.ms, ok: true, chaves: Object.keys(c), itens: contar(c) } : { http: r.http, ms: r.ms, ok: false, corpo: r.texto.slice(0, 600) };
    };
    const { prestador_id, data } = req.query;
    if (!prestador_id) {
      const r = await chamarAsaBruto(cred, "api-agendamento");
      const c = json(r.texto);
      if (r.http !== 200 || !c) return { http: r.http, corpo: r.texto.slice(0, 600) };
      const esp = new Map(lista(c.especialidades).map((e: any) => [String(e.id), String(e.descricao ?? "")]));
      return {
        prestadores: lista(c.prestadores).map((p: any) => ({
          id: String(p.id), nome: String(p.nome ?? ""), especialidade: esp.get(String(p.especialidade_id)) ?? null, ordem_chegada: !!Number(p.ordem_chegada),
        })),
      };
    }
    if (!/^\d{1,12}$/.test(prestador_id) || !data || !/^\d{4}-\d{2}-\d{2}$/.test(data)) return reply.code(400).send({ erro: "PARAMETROS_INVALIDOS" });
    const [agendados, horarios, dias] = await Promise.all([
      chamarAsaBruto(cred, "api-agendamento-horarios-agendados", { prestador_id, data }),
      chamarAsaBruto(cred, "api-agendamento-horarios-atendimento", { prestador_id, data: `${data} 00:00:00` }),
      chamarAsaBruto(cred, "api-agendamento-dias-atendimento", { prestador_id }),
    ]);
    const diasLidos = json(dias.texto);
    const agora = new Date();
    const cAg = agendados.http === 200 ? json(agendados.texto) : null;
    const cHo = horarios.http === 200 ? json(horarios.texto) : null;
    const chavesDe = (itens: any[]) => [...new Set(itens.slice(0, 50).flatMap((x) => (x && typeof x === "object" ? Object.keys(x) : [])))].sort();
    const brutosHo = cHo && cHo.status !== "error" ? lista(cHo.horarios) : [];
    const brutosAg = cAg && cAg.status !== "error" ? lista(cAg.agendamentos ?? cAg) : [];
    const consultas = cAg && cAg.status !== "error" ? NAsa.agendados(cAg) : [];
    const livres = cHo && cHo.status !== "error" ? NAsa.horarios(cHo) : [];
    const ativas = new Set(consultas.filter(ocupaHorario).map((a) => a.hora));
    const contagem = new Map<string, number>();
    livres.forEach((h) => contagem.set(h.horario, (contagem.get(h.horario) ?? 0) + 1));
    const hoje = hojeEm(agora), agoraHm = horaEm(agora);
    // Campos extras de cada horário livre (status, bloqueio...): só valores simples e curtos.
    const extras = (h: any) => Object.fromEntries(Object.entries(h && typeof h === "object" ? h : {})
      .filter(([k, v]) => k !== "horario" && k !== "agenda_id" && (v === null || ["string", "number", "boolean"].includes(typeof v)))
      .map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 40) : v]));
    const cruzamento = {
      hoje_sp: hoje,
      hora_sp: agoraHm,
      livres_da_asa: livres.length,
      livres_mostrados: filtrarLivres(livres, consultas, data, agora).length,
      livres_passados: data === hoje ? livres.filter((h) => h.horario <= agoraHm).map((h) => h.horario) : [],
      livres_sobre_consulta_ativa: [...new Set(livres.filter((h) => ativas.has(h.horario)).map((h) => h.horario))],
      livres_repetidos: [...contagem].filter(([, n]) => n > 1).map(([h, n]) => ({ horario: h, vezes: n })),
    };
    return {
      prestador_id,
      data,
      cruzamento,
      livres: brutosHo.slice(0, 80).map((h: any) => ({ horario: String(h?.horario ?? "").slice(0, 19), agenda_id: h?.agenda_id ?? null, ...extras(h) })),
      livres_chaves: chavesDe(brutosHo),
      consultas: consultas.slice(0, 80).map((a) => ({ id: a.id, hora: a.hora, status: a.status })),
      consultas_chaves: chavesDe(brutosAg),
      horarios_agendados: resumo(agendados, (c) => lista(c.agendamentos ?? c).length),
      horarios_atendimento: resumo(horarios, (c) => lista(c.horarios).length),
      dias_atendimento: dias.http === 200 && diasLidos && diasLidos.status !== "error"
        ? { http: dias.http, ok: true, dias: lista(diasLidos.dias ?? diasLidos).map((d: unknown) => String(d).slice(0, 10)).slice(0, 20) }
        : resumo(dias, () => 0),
    };
  });

  // Captura de webhook da Kentro que roda a automação de disparo na hora (botão "Enviar confirmação").
  // Só aceita o formato de captura da Kentro, em host da Kentro: o Conector faz POST nesse endereço.
  app.put<{ Params: { id: string }; Body: { url?: string } }>("/admin/tenants/:id/disparo", async (req, reply) => {
    const url = String(req.body?.url ?? "").trim();
    if (url && !disparoUrlValida(url)) return reply.code(400).send({ erro: "URL_INVALIDA" });
    const { rowCount } = await pool!.query("UPDATE tenants SET disparo_url = $1, atualizado_em = now() WHERE id = $2", [url || null, req.params.id]);
    if (!rowCount) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
    return { ok: true, disparo_url: url || null };
  });

  // Gera uma chave nova e invalida a anterior.
  app.post<{ Params: { id: string } }>("/admin/tenants/:id/rotacionar-chave", async (req, reply) => {
    const chave = "clinfy_" + randomBytes(24).toString("base64url");
    const { rowCount } = await pool!.query(
      "UPDATE tenants SET chave_instalacao_hash = $1, atualizado_em = now() WHERE id = $2",
      [hash(chave), req.params.id],
    );
    if (!rowCount) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
    return { id: req.params.id, chave_instalacao: chave };
  });

  // Saída do cliente: desliga e apaga de uma vez tudo o que dá acesso (token da Asa, chaves, captura).
  // A chave da instalação vira o hash de um valor aleatório que ninguém conhece. O histórico fica, até
  // DELETE /historico.
  app.post<{ Params: { id: string } }>("/admin/tenants/:id/desligar", async (req, reply) => {
    const { rows } = await pool!.query(
      `UPDATE tenants SET ativo = false, desligado_em = now(), asa_credencial_cifrada = NULL, chave_automacao_hash = NULL,
              disparo_url = NULL, chave_instalacao_hash = $2, atualizado_em = now()
       WHERE id = $1 RETURNING id, nome, desligado_em`,
      [req.params.id, hash(randomBytes(32).toString("base64url"))],
    );
    if (!rows[0]) return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
    req.log.info({ tenant: req.params.id }, "implantação: cliente desligado");
    return { ok: true, ...rows[0] };
  });

  // Apaga as trilhas do cliente (agendamentos, confirmações, cobranças), só depois de desligado e com o
  // nome digitado igual. A linha em tenants fica, para registro.
  app.delete<{ Params: { id: string }; Body: { confirmar?: unknown } }>("/admin/tenants/:id/historico", async (req, reply) => {
    const db = await pool!.connect();
    try {
      await db.query("BEGIN");
      const { rows } = await db.query<{ nome: string; ativo: boolean; desligado_em: Date | null }>(
        "SELECT nome, ativo, desligado_em FROM tenants WHERE id = $1 FOR UPDATE",
        [req.params.id],
      );
      const t = rows[0];
      if (!t) {
        await db.query("ROLLBACK");
        return reply.code(404).send({ erro: "TENANT_NAO_ENCONTRADO" });
      }
      if (t.ativo || !t.desligado_em) {
        await db.query("ROLLBACK");
        return reply.code(409).send({ erro: "TENANT_NAO_DESLIGADO" });
      }
      if (req.body?.confirmar !== t.nome) {
        await db.query("ROLLBACK");
        return reply.code(400).send({ erro: "CONFIRMACAO_NAO_CONFERE" });
      }
      // Todas as tabelas com tenant_id (migrações 002, 004 e 006).
      const apagados: Record<string, number> = {};
      for (const tabela of ["agendamentos", "confirmacoes", "cobrancas"]) {
        apagados[tabela] = (await db.query(`DELETE FROM ${tabela} WHERE tenant_id = $1`, [req.params.id])).rowCount ?? 0;
      }
      await db.query("COMMIT");
      req.log.info({ tenant: req.params.id, ...apagados }, "implantação: histórico do cliente apagado");
      return { ok: true, apagados };
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      db.release();
    }
  });
}
