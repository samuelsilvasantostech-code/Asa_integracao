import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

// Copilot assistido: o que o paciente pede e quando. Hoje = quinta-feira, 03/12/2026.
const C = createRequire(import.meta.url)("../../extension/core.js");
const HOJE = "2026-12-03";
const ler = (t: string) => C.intentOf(t, HOJE);

test("intenção: agendar, remarcar, cancelar e nada", () => {
  assert.equal(ler("Oi, queria marcar uma consulta").intencao, "agendar");
  assert.equal(ler("Tem horário com a Dra. Helena?").intencao, "agendar");
  assert.equal(ler("Gostaria de agendar um exame").intencao, "agendar");
  assert.equal(ler("Preciso remarcar minha consulta").intencao, "remarcar");
  assert.equal(ler("dá pra mudar o horário?").intencao, "remarcar");
  assert.equal(ler("Quero reagendar para outro dia").intencao, "remarcar");
  assert.equal(ler("Quero cancelar a consulta de amanhã").intencao, "cancelar");
  assert.equal(ler("Desmarca pra mim por favor").intencao, "cancelar");
  assert.equal(ler("Não vou poder ir amanhã").intencao, "cancelar");
  assert.equal(ler("Bom dia, qual o endereço da clínica?").intencao, null);
  assert.equal(ler("Obrigada!").intencao, null);
});

test("negação: 'não quero cancelar' não vira cancelamento", () => {
  const r = ler("Não quero cancelar, só confirmar o horário");
  assert.equal(r.intencao, null);
  assert.equal(r.negado, true);
});

test("quando: hoje, amanhã, dia da semana, data, dia do mês e semana que vem", () => {
  assert.equal(ler("pode ser hoje?").dia, "2026-12-03");
  assert.equal(ler("remarcar para amanhã").dia, "2026-12-04");
  assert.equal(ler("depois de amanhã de manhã").dia, "2026-12-05");
  assert.equal(ler("tem vaga na segunda?").dia, "2026-12-07");
  assert.equal(ler("na quinta-feira").dia, "2026-12-10", "o mesmo dia da semana é a próxima semana");
  assert.equal(ler("dia 15/12").dia, "2026-12-15");
  assert.equal(ler("pode ser 10/01?").dia, "2027-01-10", "data já passada vai para o ano seguinte");
  assert.equal(ler("lá pelo dia 20").dia, "2026-12-20");
  assert.equal(ler("dia 2").dia, "2027-01-02");
  assert.equal(ler("semana que vem").dia, "2026-12-07");
  assert.equal(ler("quero marcar").dia, null);
});

test("período e hora", () => {
  assert.equal(ler("amanhã à tarde").periodo, "tarde");
  assert.equal(ler("de manhã cedo").periodo, "manha");
  assert.equal(ler("às 14h").hora, "14:00");
  assert.equal(ler("14:30 pode?").hora, "14:30");
  assert.equal(ler("depois das 9h30").hora, "09:30");
  assert.equal(ler("quero marcar").hora, null);
});

test("última fala do paciente: só o que chegou depois da última resposta da clínica", () => {
  const msgs = [
    { direction: "in", text: "Oi", at: 1 },
    { direction: "out", text: "Olá! Como posso ajudar?", at: 2 },
    { direction: "in", text: "Preciso remarcar", at: 3 },
    { direction: "alert", text: "Atendimento transferido", at: 4 },
    { direction: "in", text: "", transcription: "pode ser quinta à tarde", at: 5 },
    { direction: "in", text: "apagada", deleted: true, at: 6 },
  ];
  assert.deepEqual(C.patientTurn(msgs), { texto: "Preciso remarcar\npode ser quinta à tarde", at: 5 });
  assert.equal(C.patientTurn([...msgs, { direction: "out", text: "Claro!", at: 7 }]), null, "a clínica já respondeu");
  assert.equal(C.patientTurn([]), null);
  assert.equal(C.patientTurn(null), null);
});

test("frase da sugestão", () => {
  const it = C.intentOf("Preciso remarcar\npode ser quinta à tarde às 14h", HOJE);
  assert.equal(it.intencao, "remarcar");
  assert.match(C.copilotText(it), /^O paciente quer remarcar · .*10\/12.* · à tarde · 14:00$/);
  assert.equal(C.copilotText(C.intentOf("Obrigada!", HOJE)), "");
});

test("pedido na aba Agendar: dia pedido ou o próximo com agenda", () => {
  const dias = ["2026-12-04", "2026-12-08", "2026-12-10"];
  assert.deepEqual(C.requestedDay(dias, "2026-12-08"), { dia: "2026-12-08", exato: true });
  assert.deepEqual(C.requestedDay(dias, "2026-12-09"), { dia: "2026-12-10", exato: false });
  assert.equal(C.requestedDay(dias, "2026-12-11"), null);
  assert.equal(C.requestedDay(dias, null), null);
});

test("pedido na aba Agendar: horários que combinam com a hora ou o período", () => {
  assert.equal(C.slotRequested("14:30", { hora: "14:00", periodo: "tarde" }), true);
  assert.equal(C.slotRequested("15:30", { hora: "14:00" }), false);
  assert.equal(C.slotRequested("11:40", { periodo: "manha" }), true);
  assert.equal(C.slotRequested("12:00", { periodo: "manha" }), false);
  assert.equal(C.slotRequested("12:00", { periodo: "tarde" }), true);
  assert.equal(C.slotRequested("18:00", { periodo: "noite" }), true);
  assert.equal(C.slotRequested("09:00", { dia: "2026-12-10" }), false);
  assert.equal(C.slotRequested("x", { periodo: "tarde" }), false);
});

test("intenção: frases de remarcar e cancelar sem a palavra exata", () => {
  assert.equal(ler("Surgiu um imprevisto, não vou conseguir ir").intencao, "cancelar");
  assert.equal(ler("Não vou conseguir comparecer amanhã").intencao, "cancelar");
  assert.equal(ler("Vou desistir da consulta").intencao, "cancelar");
  assert.equal(ler("Não preciso mais da consulta").intencao, "cancelar");
  assert.equal(ler("Pode passar minha consulta pra semana que vem?").intencao, "remarcar");
  assert.equal(ler("Consegue adiantar minha consulta?").intencao, "remarcar");
  assert.equal(ler("Dá pra transferir o horário?").intencao, "remarcar");
  assert.equal(ler("Quero mudar minha consulta").intencao, "remarcar");
  assert.equal(ler("Não vou conseguir ir, pode remarcar?").intencao, "remarcar");
  assert.equal(ler("Não quero cancelar, só confirmar").intencao, null);
  assert.equal(ler("Vou passar aí amanhã").intencao, null);
});
