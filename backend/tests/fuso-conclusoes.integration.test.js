// Testes de integração: conclusões contadas no DIA CIVIL DE MANAUS (correção de
// fuso de 17/12/2026) contra um banco PostgreSQL de DESENVOLVIMENTO (cria e apaga
// protocolos TESTE-FUSO-*).
//
// historico.created_at é timestamp SEM fuso, gravado no fuso da sessão do banco
// (UTC nos servidores). A forma antiga "(created_at AT TIME ZONE 'America/Manaus')"
// jogava as conclusões feitas depois das 16h de Manaus para o dia seguinte (e as do
// último dia do mês, para o mês seguinte). Aqui gravamos conclusões às 17h00 e
// 18h30 de Manaus e conferimos dia/mês em todas as telas que contam produtividade.
//
// Rodar como os outros de integração (banco LOCAL descartável). Para reproduzir a
// produção, rode também com a sessão do banco em UTC - é nela que o bug aparecia:
//   RUN_DB_TESTS=1 DB_HOST=localhost npm test
//   PGOPTIONS="-c timezone=UTC" RUN_DB_TESTS=1 DB_HOST=localhost npm test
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

const PREFIXO = 'TESTE-FUSO-';

// Sexta 15/03/2030 17:00 em Manaus (21:00Z) e domingo 31/03/2030 18:30 em Manaus
// (22:30Z, último dia do mês). Datas futuras para não colidir com outros dados.
const CONCLUSAO_A = '2030-03-15T21:00:00.000Z';
const CONCLUSAO_B = '2030-03-31T22:30:00.000Z';

test('conclusões contam no dia/mês de Manaus (Dashboard, Histórico, Minha Produtividade, Relatórios, API)', opts, async (t) => {
  const pool = require('../config/database');
  const { paraDataISO } = require('../services/prazo-service');
  const app = express();
  app.use(express.json());
  app.use('/api/protocolos', require('../routes/protocolos'));
  app.use('/api/relatorios', require('../routes/relatorios'));
  app.use('/api/produtividade', require('../routes/produtividade'));
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const raiz = `http://127.0.0.1:${server.address().port}/api`;
  const segredo = process.env.JWT_SECRET || 'seu-secret-aqui-mude-em-producao';

  const usuarios = (await pool.query('SELECT id, nome, cargo, email FROM usuarios WHERE ativo = true ORDER BY id')).rows;
  const sup = usuarios.find((u) => u.cargo === 'Supervisor');
  const reg = usuarios.find((u) => u.cargo === 'Registrador');
  assert.ok(sup && reg, 'o banco precisa de 1 Supervisor e 1 Registrador');

  const token = (u) => jwt.sign({ id: u.id, cargo: u.cargo, email: u.email, nome: u.nome }, segredo);
  const api = async (caminho, usuario) => {
    const headers = usuario
      ? { Authorization: `Bearer ${token(usuario)}` }
      : { 'X-API-Key': process.env.PAINEL_API_KEY || '' };
    const r = await fetch(`${raiz}${caminho}`, { headers });
    let json = null;
    try { json = await r.json(); } catch { /* sem corpo */ }
    return { status: r.status, body: json };
  };

  const servicoId = (await pool.query(
    "INSERT INTO servicos (nome, prazo, tipo_prazo, ativo) VALUES ($1, 3, 'uteis', true) RETURNING id",
    [`${PREFIXO}serv`]
  )).rows[0].id;

  let seq = 0;
  const novoProtocolo = async (status, dataEntrada) => {
    const numero = `${PREFIXO}${Date.now()}-${++seq}`;
    const r = await pool.query(
      `INSERT INTO protocolos (numero, servico_id, responsavel_id, data_entrada, data_vencimento, status)
       VALUES ($1, $2, $3, $4, '2030-04-30', $5) RETURNING id`,
      [numero, servicoId, reg.id, dataEntrada, status]
    );
    return { id: r.rows[0].id, numero };
  };
  // Grava o INSTANTE da conclusão; a coluna sem fuso guarda o relógio da sessão,
  // exatamente como o NOW() das rotas faz em produção.
  const conclusao = (protocoloId, instante) => pool.query(
    "INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at) VALUES ($1, $2, 'CONCLUSAO', 'teste de fuso', $3::timestamptz)",
    [protocoloId, reg.id, instante]
  );

  try {
    const a = await novoProtocolo('concluido', '2030-03-11');
    const b = await novoProtocolo('concluido', '2030-03-25');
    const c = await novoProtocolo('andamento', '2030-03-15');
    await conclusao(a.id, CONCLUSAO_A);
    await conclusao(b.id, CONCLUSAO_B);

    await t.test('Histórico de Produção: conclusão das 17h fica no próprio dia e devolve o instante real', async () => {
      const r = await api(`/protocolos/historico-producao?data=2030-03-15&registrador_id=${reg.id}`, sup);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const lin = r.body.find((x) => x.protocolo_id === a.id);
      assert.ok(lin, 'a conclusão das 17h de 15/03 tem que aparecer em 15/03');
      assert.equal(new Date(lin.concluido_em).toISOString(), CONCLUSAO_A);
      assert.equal(lin.dias_para_concluir, 4);
      const r2 = await api(`/protocolos/historico-producao?data=2030-03-16&registrador_id=${reg.id}`, sup);
      assert.ok(!r2.body.some((x) => x.protocolo_id === a.id), 'não pode aparecer no dia seguinte');
    });

    await t.test('Dashboard: concluídos por dia e por mês (último dia do mês às 18h30 fica no mês certo)', async () => {
      const dia = async (d) => (await api(`/protocolos/dashboard/stats?data_inicio=${d}&data_fim=${d}&responsavel_id=${reg.id}`, sup)).body.concluidos_mes;
      assert.equal(await dia('2030-03-15'), 1);
      assert.equal(await dia('2030-03-16'), 0);
      const mes = async (m) => (await api(`/protocolos/dashboard/stats?mes=${m}&ano=2030&responsavel_id=${reg.id}`, sup)).body.concluidos_mes;
      assert.equal(await mes(3), 2);
      assert.equal(await mes(4), 0);
    });

    await t.test('Minha Produtividade: conclusão no dia certo e grupo "Em andamento" preenchido', async () => {
      const r = await api('/protocolos/minha-produtividade?data_inicio=2030-03-15&data_fim=2030-03-15', reg);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const lin = r.body.grupos.concluido.filter((x) => x.protocolo_id === a.id);
      assert.equal(lin.length, 1);
      assert.equal(lin[0].data_conclusao, '2030-03-15');
      assert.ok(r.body.grupos.em_andamento.some((x) => x.id === c.id), 'protocolo em andamento tem que aparecer em "Em andamento"');
      const r2 = await api('/protocolos/minha-produtividade?data_inicio=2030-03-16&data_fim=2030-03-16', reg);
      assert.ok(!r2.body.grupos.concluido.some((x) => x.protocolo_id === a.id));
    });

    await t.test('Relatórios: total de concluídos por funcionário no dia certo', async () => {
      const total = async (d) => {
        const r = await api(`/relatorios/produtividade?data_inicio=${d}&data_fim=${d}`, sup);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        return (Array.isArray(r.body) ? r.body : r.body.funcionarios || []).find((u) => u.id === reg.id)?.total_concluidos;
      };
      assert.equal(await total('2030-03-15'), 1);
      assert.equal(await total('2030-03-16'), 0);
    });

    await t.test('API de Produtividade: detalhe com instante real e série no dia/mês certo', async () => {
      const det = await api(`/produtividade/detalhe?data_inicio=2030-03-15&data_fim=2030-03-15&registrador_id=${reg.id}`);
      assert.equal(det.status, 200, JSON.stringify(det.body));
      const item = det.body.itens.find((x) => x.protocolo_id === a.id);
      assert.ok(item, 'a conclusão tem que aparecer no detalhe de 15/03');
      assert.equal(new Date(item.concluido_em).toISOString(), CONCLUSAO_A);
      assert.equal(item.dias_para_concluir, 4);

      const serie = await api(`/produtividade/serie?data_inicio=2030-03-01&data_fim=2030-04-30&agrupar_por=dia&registrador_id=${reg.id}`);
      assert.equal(serie.status, 200, JSON.stringify(serie.body));
      const dias = serie.body.serie.map((x) => paraDataISO(new Date(x.periodo_inicio)));
      assert.deepEqual(dias.sort(), ['2030-03-15', '2030-03-31']);
    });
  } finally {
    await pool.query('DELETE FROM historico WHERE protocolo_id IN (SELECT id FROM protocolos WHERE numero LIKE $1)', [`${PREFIXO}%`]);
    await pool.query('DELETE FROM protocolos WHERE numero LIKE $1', [`${PREFIXO}%`]);
    await pool.query('DELETE FROM servicos WHERE nome LIKE $1', [`${PREFIXO}%`]);
    await new Promise((r) => server.close(r));
    await pool.end();
  }
});
