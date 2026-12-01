-- Clinicorp: busca de paciente por nome (GET /patient/get aceita Name). Acrescenta o parâmetro à rota de
-- paciente sem mexer no resto da configuração (que pode ter sido editada pela Central).
-- test/clinicorp.test.ts confere que 016 + esta migração dão o arquivo src/erp/conectores/clinicorp.json.
UPDATE conectores
   SET config = jsonb_set(config, '{rotas,GET /pacientes,query,Name}', '"{{query.nome}}"')
 WHERE slug = 'clinicorp'
   AND jsonb_typeof(config #> '{rotas,GET /pacientes,query}') = 'object'
   AND NOT (config #> '{rotas,GET /pacientes,query}' ? 'Name');
