import assert from "node:assert/strict";
import { test } from "node:test";

// Busca de paciente por nome: validação do nome e quais conectores a aceitam.
const { nomeDeBusca } = await import("../src/routes/consulta.js");
const { aceitaBuscaPorNome, PadraoAdapter } = await import("../src/erp/padrao/adaptador.js");
const { CONECTOR_PADRAO } = await import("../src/erp/conector/motor.js");

test("nome de busca: 3 a 80 caracteres, 3 letras, sem dígitos, espaços normalizados", () => {
  assert.equal(nomeDeBusca("  Maria   da  Silva "), "Maria da Silva");
  assert.equal(nomeDeBusca("José"), "José");
  for (const ruim of [undefined, "", "ab", "a b", "Maria 2", "123.456.789-09", "x".repeat(81), "--- ..."]) assert.equal(nomeDeBusca(ruim), null, String(ruim));
});

test("só o conector que usa query.nome oferece a busca por nome", () => {
  const log = { info() {}, warn() {} };
  assert.equal(aceitaBuscaPorNome(CONECTOR_PADRAO), false);
  assert.equal(new PadraoAdapter({}, log).buscarPorNome, undefined);
  const cfg = { ...CONECTOR_PADRAO, rotas: { "GET /pacientes": { metodo: "GET", caminho: "/p", query: { n: "{{query.nome}}" } } } } as any;
  assert.equal(aceitaBuscaPorNome(cfg), true);
  assert.equal(typeof new PadraoAdapter({}, log, cfg).buscarPorNome, "function");
});
