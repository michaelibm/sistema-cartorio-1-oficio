// Testes de integração da Fila de Conferência contra um banco PostgreSQL de
// DESENVOLVIMENTO (cria e apaga protocolos TESTE-CONF-*).
//
// Rodar (banco do docker compose local, com a migration 010 aplicada):
//   cd backend
//   RUN_DB_TESTS=1 DB_HOST=localhost DB_PASSWORD=<senha do .env> npm test
//
// Nunca aponte para o banco de produção: sem RUN_DB_TESTS=1 estes testes são
// ignorados, e eles recusam rodar se DB_HOST não for localhost/127.0.0.1.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const RODAR = process.env.RUN_DB_TESTS === '1';
const HOST_OK = ['localhost', '127.0.0.1'].includes(process.env.DB_HOST || 'localhost');
const opts = { skip: !RODAR ? 'defina RUN_DB_TESTS=1 para rodar' : !HOST_OK ? 'DB_HOST não é local' : false };

const PREFIXO = 'TESTE-CONF-';

test('Fila de Conferência (envio, listagem, puxada, distribuição, cancelamento)', opts, async (t) => {
  const pool = require('../config/database');
  const { calcularVencimento, calcularLimiteConferencia, hojeManaus } = require('../services/prazo-service');
  const protocoloRoutes = require('../routes/protocolos');
  const conferenciaRoutes = require('../routes/conferencia');

  const app = express();
  app.use(express.json());
  app.use('/api/protocolos', protocoloRoutes);
  app.use('/api/conferencia', conferenciaRoutes);
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const raiz = `http://127.0.0.1:${server.address().port}/api`;
  const segredo = process.env.JWT_SECRET || 'seu-secret-aqui-mude-em-producao';

  const usuarios = (await pool.query('SELECT id, nome, cargo, email FROM usuarios WHERE ativo = true ORDER BY id')).rows;
  const sup = usuarios.find((u) => u.cargo === 'Supervisor');
  const regs = usuarios.filter((u) => u.cargo === 'Registrador');
  assert.ok(sup && regs.length >= 2, 'o banco precisa de 1 Supervisor e 2 Registradores');
  const [reg1, reg2] = regs;

  const token = (u) => jwt.sign({ id: u.id, cargo: u.cargo, email: u.email, nome: u.nome }, segredo);
  const api = async (metodo, caminho, usuario, corpo) => {
    const r = await fetch(`${raiz}${caminho}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token(usuario)}` },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    let json = null;
    try { json = await r.json(); } catch { /* sem corpo */ }
    return { status: r.status, body: json };
  };

  const sv = {};
  for (const [chave, prazo, tipo, ativo] of [['u3', 3, 'uteis', true], ['u5', 5, 'uteis', true], ['inativo', 3, 'uteis', false]]) {
    sv[chave] = (await pool.query(
      'INSERT INTO servicos (nome, prazo, tipo_prazo, ativo) VALUES ($1, $2, $3, $4) RETURNING id',
      [`${PREFIXO}serv-${chave}`, prazo, tipo, ativo]
    )).rows[0].id;
  }
  // Colunas/tabela de produção que não estão no init.sql (lacuna conhecida; ver AGENTS.md).
  await pool.query(`
    ALTER TABLE protocolos
      ADD COLUMN IF NOT EXISTS tem_orcamento boolean DEFAULT false,
      ADD COLUMN IF NOT EXISTS orcamento_valor numeric,
      ADD COLUMN IF NOT EXISTS orcamento_pago boolean DEFAULT false,
      ADD COLUMN IF NOT EXISTS prioridade integer DEFAULT 2`);

  let seq = 0;
  const novoProtocolo = async ({ status = 'andamento', responsavel = reg1, servico = sv.u3 } = {}) => {
    const num = `${PREFIXO}${Date.now()}-${++seq}`;
    const r = await pool.query(
      `INSERT INTO protocolos (numero, servico_id, responsavel_id, data_entrada, data_vencimento, prazo_base_data, status,
                               data_conclusao)
       VALUES ($1, $2, $3, '2026-11-02', '2026-12-01', '2026-11-02', $4::varchar, CASE WHEN $4::varchar = 'concluido' THEN '2026-11-30'::date END)
       RETURNING id`,
      [num, servico, responsavel.id, status]
    );
    return { id: r.rows[0].id, numero: num };
  };
  const conf = async (protocoloId) => (await pool.query(
    'SELECT * FROM protocolo_conferencias WHERE protocolo_id = $1 ORDER BY id DESC LIMIT 1', [protocoloId])).rows[0];
  const proto = async (id) => (await pool.query(
    `SELECT status, responsavel_id, servico_id, data_vencimento::text AS data_vencimento,
            prazo_base_data::text AS prazo_base_data, data_conclusao::text AS data_conclusao FROM protocolos WHERE id = $1`, [id])).rows[0];
  const contaHist = async (id, acao) => Number((await pool.query(
    'SELECT COUNT(*) FROM historico WHERE protocolo_id = $1 AND acao = $2', [id, acao])).rows[0].count);

  try {
    const p1 = await novoProtocolo();
    const p2 = await novoProtocolo({ status: 'concluido' });
    const p3 = await novoProtocolo();

    await t.test('1. enviar a partir de andamento: conclui, 1 CONCLUSAO e conferência pendente com limite de 24h úteis', async () => {
      const r = await api('POST', `/protocolos/${p1.id}/enviar-conferencia`, reg1);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const p = await proto(p1.id);
      assert.equal(p.status, 'concluido');
      assert.equal(p.data_conclusao, hojeManaus());
      assert.equal(await contaHist(p1.id, 'CONCLUSAO'), 1);
      assert.equal(await contaHist(p1.id, 'ENVIO_CONFERENCIA'), 1);
      const c = await conf(p1.id);
      assert.equal(c.status, 'pendente');
      assert.equal(c.executado_por_id, reg1.id);
      assert.equal(c.enviado_por_id, reg1.id);
      const feriados = (await pool.query('SELECT data FROM feriados')).rows.map((f) => f.data);
      assert.equal(c.prazo_limite.toISOString(), calcularLimiteConferencia(c.enviado_em, feriados).toISOString());
      assert.ok(c.prazo_limite > c.enviado_em);
    });

    await t.test('2. reenviar o mesmo protocolo -> 409', async () => {
      const r = await api('POST', `/protocolos/${p1.id}/enviar-conferencia`, reg1);
      assert.equal(r.status, 409);
      assert.match(r.body.message, /já está na Fila de Conferência/);
    });

    await t.test('3. enviar um protocolo já concluído entra na fila sem nova CONCLUSAO', async () => {
      const r = await api('POST', `/protocolos/${p2.id}/enviar-conferencia`, reg1);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(await contaHist(p2.id, 'CONCLUSAO'), 0);
      assert.equal((await conf(p2.id)).status, 'pendente');
    });

    await t.test('3b. permissões e status do envio', async () => {
      const outro = await api('POST', `/protocolos/${p3.id}/enviar-conferencia`, reg2); // p3 é do reg1
      assert.equal(outro.status, 403);
      const aguard = await novoProtocolo({ status: 'aguardando' });
      const r = await api('POST', `/protocolos/${aguard.id}/enviar-conferencia`, sup);
      assert.equal(r.status, 400);
    });

    await t.test('4. GET /api/conferencia lista, ordena atrasados primeiro e marca atrasado/pode_puxar', async () => {
      await pool.query("UPDATE protocolo_conferencias SET prazo_limite = NOW() - interval '5 hours' WHERE protocolo_id = $1", [p2.id]);
      const r = await api('GET', '/conferencia', reg2);
      assert.equal(r.status, 200);
      const nossos = r.body.filter((x) => x.numero.startsWith(PREFIXO));
      assert.deepEqual(nossos.map((x) => x.protocolo_id), [p2.id, p1.id]);
      assert.equal(nossos[0].atrasado, true);
      assert.equal(nossos[1].atrasado, false);
      assert.equal(nossos[0].pode_puxar, true);
      assert.equal(nossos[0].executado_por_nome, reg1.nome);
      const do1 = await api('GET', '/conferencia', reg1);
      assert.ok(do1.body.filter((x) => x.numero.startsWith(PREFIXO)).every((x) => x.pode_puxar === false));
      const lista = await api('GET', '/protocolos?status=concluido', sup);
      const linha = lista.body.find((x) => x.id === p1.id);
      assert.equal(linha.conferencia_id, (await conf(p1.id)).id);
      assert.ok(linha.conferencia_prazo_limite);
    });

    await t.test('5. o próprio executor não puxa (403) e Supervisor não distribui para o executor (403)', async () => {
      const c = await conf(p1.id);
      const a = await api('POST', `/conferencia/${c.id}/puxar`, reg1, { servico_id: sv.u3 });
      assert.equal(a.status, 403);
      assert.match(a.body.message, /outro registrador/);
      const b = await api('POST', `/conferencia/${c.id}/puxar`, sup, { servico_id: sv.u3, novo_responsavel_id: reg1.id });
      assert.equal(b.status, 403);
      assert.equal((await conf(p1.id)).status, 'pendente');
    });

    await t.test('5b. validações: serviço obrigatório/inativo, Supervisor sem destino, destino que não é Registrador', async () => {
      const c = await conf(p1.id);
      assert.equal((await api('POST', `/conferencia/${c.id}/puxar`, reg2, {})).status, 400);
      assert.equal((await api('POST', `/conferencia/${c.id}/puxar`, reg2, { servico_id: sv.inativo })).status, 404);
      assert.equal((await api('POST', `/conferencia/${c.id}/puxar`, sup, { servico_id: sv.u3 })).status, 400);
      assert.equal((await api('POST', `/conferencia/${c.id}/puxar`, sup, { servico_id: sv.u3, novo_responsavel_id: sup.id })).status, 400);
      assert.equal((await api('POST', `/conferencia/${c.id}/puxar`, reg2, { servico_id: sv.u3, novo_responsavel_id: reg1.id })).status, 403);
      assert.equal((await conf(p1.id)).status, 'pendente');
    });

    await t.test('6. outro registrador puxa: andamento com o serviço escolhido e prazo a partir de hoje', async () => {
      const c = await conf(p1.id);
      const r = await api('POST', `/conferencia/${c.id}/puxar`, reg2, { servico_id: sv.u5 });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const p = await proto(p1.id);
      assert.equal(p.status, 'andamento');
      assert.equal(p.responsavel_id, reg2.id);
      assert.equal(p.servico_id, sv.u5);
      assert.equal(p.data_conclusao, null);
      assert.equal(p.prazo_base_data, hojeManaus());
      const feriados = (await pool.query('SELECT data FROM feriados')).rows.map((f) => f.data);
      assert.equal(p.data_vencimento, calcularVencimento(hojeManaus(), 5, 'uteis', feriados));
      const c2 = await conf(p1.id);
      assert.equal(c2.status, 'puxado');
      assert.equal(c2.puxado_por_id, reg2.id);
      assert.equal(c2.distribuido_por_id, null);
      assert.ok(c2.puxado_em);
      assert.equal(await contaHist(p1.id, 'PUXADA_CONFERENCIA'), 1);
      assert.equal(await contaHist(p1.id, 'transferencia'), 1);
    });

    await t.test('7. segundo puxar da mesma conferência -> 409', async () => {
      const c = await conf(p1.id);
      const r = await api('POST', `/conferencia/${c.id}/puxar`, reg2, { servico_id: sv.u3 });
      assert.equal(r.status, 409);
      assert.match(r.body.message, /já foi puxado/);
    });

    await t.test('8. /transferir manual de protocolo com conferência pendente cancela a conferência', async () => {
      await api('POST', `/protocolos/${p3.id}/enviar-conferencia`, reg1);
      assert.equal((await conf(p3.id)).status, 'pendente');
      const r = await api('POST', `/protocolos/${p3.id}/transferir`, sup, { novo_responsavel_id: reg2.id, servico_id: sv.u3 });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const c = await conf(p3.id);
      assert.equal(c.status, 'cancelado');
      assert.equal(c.cancelado_por_id, sup.id);
      assert.equal(await contaHist(p3.id, 'CONFERENCIA_CANCELADA'), 1);
      const lista = (await api('GET', '/conferencia', sup)).body;
      assert.ok(!lista.some((x) => x.protocolo_id === p3.id));
    });

    await t.test('8b. reabrir, cancelar e editar o status também cancelam a conferência pendente', async () => {
      const a = await novoProtocolo({ status: 'concluido' });
      await api('POST', `/protocolos/${a.id}/enviar-conferencia`, sup);
      const r1 = await api('POST', `/protocolos/${a.id}/reabrir`, sup, { novo_servico_id: sv.u3, novo_responsavel_id: reg1.id });
      assert.equal(r1.status, 200, JSON.stringify(r1.body));
      assert.equal((await conf(a.id)).status, 'cancelado');

      const b = await novoProtocolo({ status: 'concluido' });
      await api('POST', `/protocolos/${b.id}/enviar-conferencia`, sup);
      assert.equal((await api('DELETE', `/protocolos/${b.id}`, sup)).status, 200);
      assert.equal((await conf(b.id)).status, 'cancelado');

      const c = await novoProtocolo({ status: 'concluido' });
      await api('POST', `/protocolos/${c.id}/enviar-conferencia`, sup);
      const r3 = await api('PUT', `/protocolos/${c.id}`, sup, { status: 'andamento' });
      assert.equal(r3.status, 200, JSON.stringify(r3.body));
      assert.equal((await conf(c.id)).status, 'cancelado');

      const d = await novoProtocolo({ status: 'concluido' });
      await api('POST', `/protocolos/${d.id}/enviar-conferencia`, sup);
      const r4 = await api('POST', `/protocolos/${d.id}/adicionar-servico`, sup, { servico_id: sv.u5 });
      assert.equal(r4.status, 200, JSON.stringify(r4.body));
      assert.equal((await conf(d.id)).status, 'cancelado');

      // editar sem mudar o status NÃO cancela
      const e = await novoProtocolo({ status: 'concluido' });
      await api('POST', `/protocolos/${e.id}/enviar-conferencia`, sup);
      await api('PUT', `/protocolos/${e.id}`, sup, { observacoes: 'só uma observação', status: 'concluido' });
      assert.equal((await conf(e.id)).status, 'pendente');
    });

    await t.test('9. Supervisor distribui para um registrador (marca distribuido_por_id); destino não-executor', async () => {
      const c = await conf(p2.id);
      const r = await api('POST', `/conferencia/${c.id}/puxar`, sup, { servico_id: sv.u3, novo_responsavel_id: reg2.id });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const c2 = await conf(p2.id);
      assert.equal(c2.status, 'puxado');
      assert.equal(c2.puxado_por_id, reg2.id);
      assert.equal(c2.distribuido_por_id, sup.id);
      assert.equal((await proto(p2.id)).responsavel_id, reg2.id);
    });

    await t.test('10. minha-produtividade do executor continua mostrando a conclusão depois da puxada', async () => {
      assert.equal((await proto(p1.id)).responsavel_id, reg2.id); // agora é do conferente
      const r = await api('GET', '/protocolos/minha-produtividade?periodo=mes', reg1);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const lin = r.body.grupos.concluido.filter((x) => x.numero === p1.numero);
      assert.equal(lin.length, 1);
      assert.equal(lin[0].data_conclusao, hojeManaus());
      assert.equal(lin[0].protocolo_id, p1.id);
      // o conferente ainda não concluiu: não ganha crédito
      const r2 = await api('GET', '/protocolos/minha-produtividade?periodo=mes', reg2);
      assert.ok(!r2.body.grupos.concluido.some((x) => x.numero === p1.numero));
      // período futuro não traz nada
      const r3 = await api('GET', '/protocolos/minha-produtividade?data_inicio=2030-01-01&data_fim=2030-01-31', reg1);
      assert.equal(r3.body.grupos.concluido.length, 0);
    });

    await t.test('11. acesso: Atendente recebe 403 na fila', async () => {
      const r = await api('GET', '/conferencia', { id: 999999, nome: 'X', cargo: 'Atendente', email: 'x@x' });
      assert.equal(r.status, 403);
    });
  } finally {
    await pool.query("DELETE FROM historico WHERE protocolo_id IN (SELECT id FROM protocolos WHERE numero LIKE $1)", [`${PREFIXO}%`]);
    await pool.query("DELETE FROM protocolo_servicos WHERE protocolo_id IN (SELECT id FROM protocolos WHERE numero LIKE $1)", [`${PREFIXO}%`]);
    await pool.query("DELETE FROM protocolos WHERE numero LIKE $1", [`${PREFIXO}%`]);
    await pool.query("DELETE FROM servicos WHERE nome LIKE $1", [`${PREFIXO}%`]);
    await new Promise((r) => server.close(r));
    await pool.end();
  }
});
