const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authMiddleware } = require('../middleware/auth');

// Regra de prazo (data-base, dias úteis, feriados, fuso de Manaus) centralizada em
// services/prazo-service.js - ver o cabeçalho daquele arquivo.
const {
  hojeManaus,
  paraDataISO,
  calcularDataVencimento,
  iniciaNovaExecucao,
  formatarDataBR,
  calcularLimiteConferenciaDB,
  formatarDataHoraManaus,
} = require('../services/prazo-service');
const { transferirProtocolo } = require('../services/transferencia-service');
const { cancelarConferenciaPendente } = require('../services/conferencia-service');

// Listar todos os protocolos (com controle de permissões)
router.get('/', authMiddleware, async (req, res) => {
  try {
    const { status, responsavel_id, busca } = req.query;

    // Na fila (aguardando) mostramos quem criou o protocolo, a partir do registro
    // CRIACAO do histórico. Só nessa consulta para não pesar nas listagens grandes.
    // historico não tem índice em protocolo_id: o DISTINCT ON varre a tabela uma
    // única vez (~40ms em produção) em vez de uma vez por item da fila (LATERAL, ~320ms).
    const incluirCriador = status === 'aguardando';

    let query = `
      SELECT p.*, s.nome as servico_nome, s.prazo, s.tipo_prazo,
             u.nome as responsavel_nome, u.cargo as responsavel_cargo, u.setor as responsavel_setor,
             d.nome as devolvido_por_nome,
             cf.id as conferencia_id, cf.prazo_limite as conferencia_prazo_limite
             ${incluirCriador ? ', criador.nome as criado_por_nome' : ''}
      FROM protocolos p
      JOIN servicos s ON p.servico_id = s.id
      JOIN usuarios u ON p.responsavel_id = u.id
      LEFT JOIN usuarios d ON p.devolvido_por_id = d.id
      LEFT JOIN protocolo_conferencias cf ON cf.protocolo_id = p.id AND cf.status = 'pendente'
      ${incluirCriador ? `
      LEFT JOIN (
        SELECT DISTINCT ON (h.protocolo_id) h.protocolo_id, uc.nome
        FROM historico h
        JOIN protocolos pa ON pa.id = h.protocolo_id AND pa.status = 'aguardando'
        JOIN usuarios uc ON uc.id = h.usuario_id
        WHERE h.acao = 'CRIACAO'
        ORDER BY h.protocolo_id, h.created_at ASC
      ) criador ON criador.protocolo_id = p.id` : ''}
      WHERE 1=1
    `;

    const params = [];
    let paramCount = 1;

    if (req.user.cargo === 'Registrador') {
      if (status === 'aguardando') {
        // Fila de atendimento: registrador vê TODOS os aguardando
        query += ` AND p.status = 'aguardando'`;
      } else {
        // Demais consultas: registrador só vê os próprios
        query += ` AND p.responsavel_id = $${paramCount}`;
        params.push(req.user.id);
        paramCount++;
        if (status) {
          query += ` AND p.status = $${paramCount}`;
          params.push(status);
          paramCount++;
        }
      }
    } else {
      if (status) {
        query += ` AND p.status = $${paramCount}`;
        params.push(status);
        paramCount++;
      }
    }

    if (responsavel_id && req.user.cargo !== 'Registrador') {
      query += ` AND p.responsavel_id = $${paramCount}`;
      params.push(responsavel_id);
      paramCount++;
    }

    // Busca por número (usada na barra de busca e no modal de Distribuir em massa)
    if (busca) {
      query += ` AND p.numero ILIKE $${paramCount}`;
      params.push(`%${busca}%`);
      paramCount++;
    }

    query += ' ORDER BY p.data_entrada DESC, p.data_vencimento ASC';
    if (busca) {
      query += ' LIMIT 20';
    }

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao listar protocolos:', error);
    res.status(500).json({ message: 'Erro ao listar protocolos' });
  }
});

// Listar sessões ativas do usuário logado
router.get('/minhas-sessoes', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ps.id as sessao_id, ps.protocolo_id, ps.iniciado_em,
              p.numero, p.status, s.nome as servico_nome
       FROM protocolo_sessoes ps
       JOIN protocolos p ON ps.protocolo_id = p.id
       JOIN servicos s ON p.servico_id = s.id
       WHERE ps.usuario_id = $1 AND ps.pausado_em IS NULL
       ORDER BY ps.iniciado_em DESC`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao listar sessões ativas:', error);
    res.status(500).json({ message: 'Erro ao listar sessões' });
  }
});

// Relatório: protocolos trabalhados por usuário em uma data
router.get('/relatorio-sessoes', authMiddleware, async (req, res) => {
  try {
    const { data, usuario_id } = req.query;
    const dataFiltro = data || hojeManaus();

    let params = [dataFiltro];
    let userFilter = '';
    if (usuario_id && req.user.cargo !== 'Registrador') {
      userFilter = ' AND ps.usuario_id = $2';
      params.push(usuario_id);
    } else if (req.user.cargo === 'Registrador') {
      userFilter = ' AND ps.usuario_id = $2';
      params.push(req.user.id);
    }

    const result = await pool.query(
      `SELECT u.nome as usuario_nome, u.cargo, u.setor,
              COUNT(DISTINCT ps.protocolo_id) as total_protocolos,
              COUNT(ps.id) as total_sessoes,
              SUM(EXTRACT(EPOCH FROM (COALESCE(ps.pausado_em, NOW()) - ps.iniciado_em))/60)::INTEGER as minutos_trabalhados,
              json_agg(DISTINCT jsonb_build_object(
                'protocolo_id', p.id,
                'numero', p.numero,
                'servico', s.nome,
                'status', p.status
              )) as protocolos
       FROM protocolo_sessoes ps
       JOIN usuarios u ON ps.usuario_id = u.id
       JOIN protocolos p ON ps.protocolo_id = p.id
       JOIN servicos s ON p.servico_id = s.id
       WHERE DATE(ps.iniciado_em AT TIME ZONE 'America/Manaus') = $1
       ${userFilter}
       GROUP BY u.id, u.nome, u.cargo, u.setor
       ORDER BY total_protocolos DESC`,
      params
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao gerar relatório de sessões:', error);
    res.status(500).json({ message: 'Erro ao gerar relatório' });
  }
});

// Histórico de produção: conclusões com filtros por data, registrador e número
router.get('/historico-producao', authMiddleware, async (req, res) => {
  try {
    const { data, data_inicio, data_fim, registrador_id, numero } = req.query;

    const conditions = [`h.acao = 'CONCLUSAO'`];
    const params = [];

    if (req.user.cargo === 'Registrador') {
      params.push(req.user.id);
      conditions.push(`h.usuario_id = $${params.length}`);
    } else if (registrador_id) {
      params.push(Number(registrador_id));
      conditions.push(`h.usuario_id = $${params.length}`);
    }

    if (numero && numero.trim()) {
      params.push(`%${numero.trim()}%`);
      conditions.push(`p.numero ILIKE $${params.length}`);
    } else if (data_inicio && data_fim) {
      params.push(data_inicio);
      conditions.push(`(h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date >= $${params.length}`);
      params.push(data_fim);
      conditions.push(`(h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date <= $${params.length}`);
    } else {
      const dataFiltro = data || hojeManaus();
      params.push(dataFiltro);
      conditions.push(`(h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date = $${params.length}`);
    }

    const result = await pool.query(`
      SELECT
        h.id as historico_id,
        h.created_at::timestamptz as concluido_em,
        p.id as protocolo_id,
        p.numero,
        p.data_entrada,
        p.data_vencimento,
        p.status,
        s.nome as servico_nome,
        u.id as registrador_id,
        u.nome as registrador_nome,
        u.setor as registrador_setor,
        resp.nome as responsavel_atual_nome,
        resp.cargo as responsavel_atual_cargo,
        ((h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date - p.data_entrada::date) as dias_para_concluir
      FROM historico h
      JOIN protocolos p ON h.protocolo_id = p.id
      JOIN servicos s ON p.servico_id = s.id
      JOIN usuarios u ON h.usuario_id = u.id
      LEFT JOIN usuarios resp ON p.responsavel_id = resp.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY h.created_at DESC
      LIMIT 500
    `, params);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar histórico de produção:', error);
    res.status(500).json({ message: 'Erro ao buscar histórico' });
  }
});

// Minha Produtividade
router.get('/minha-produtividade', authMiddleware, async (req, res) => {
  try {
    const { periodo, data_inicio, data_fim } = req.query;
    const params = [req.user.id];
    let dateFilter = '';
    let i = 2;

    // Filtra por data_entrada OU data_conclusao para capturar tanto
    // protocolos criados quanto concluídos no período
    if (periodo === 'hoje') {
      dateFilter = ` AND (
        (p.data_entrada AT TIME ZONE 'America/Manaus')::date = (NOW() AT TIME ZONE 'America/Manaus')::date
        OR (p.data_conclusao IS NOT NULL AND (p.data_conclusao AT TIME ZONE 'America/Manaus')::date = (NOW() AT TIME ZONE 'America/Manaus')::date)
      )`;
    } else if (periodo === 'semana') {
      dateFilter = ` AND (
        p.data_entrada >= date_trunc('week', NOW() AT TIME ZONE 'America/Manaus')
        OR (p.data_conclusao IS NOT NULL AND p.data_conclusao >= date_trunc('week', NOW() AT TIME ZONE 'America/Manaus'))
      )`;
    } else if (periodo === 'mes') {
      dateFilter = ` AND (
        p.data_entrada >= date_trunc('month', NOW() AT TIME ZONE 'America/Manaus')
        OR (p.data_conclusao IS NOT NULL AND p.data_conclusao >= date_trunc('month', NOW() AT TIME ZONE 'America/Manaus'))
      )`;
    } else if (data_inicio && data_fim) {
      dateFilter = ` AND (
        (p.data_entrada::date >= $${i}::date AND p.data_entrada::date <= $${i+1}::date)
        OR (p.data_conclusao IS NOT NULL AND p.data_conclusao::date >= $${i}::date AND p.data_conclusao::date <= $${i+1}::date)
      )`;
      params.push(data_inicio, data_fim); i += 2;
    }

    const result = await pool.query(`
      SELECT p.id, p.numero, p.status, p.data_entrada, p.data_vencimento, p.data_conclusao,
             s.nome as servico_nome
      FROM protocolos p
      JOIN servicos s ON p.servico_id = s.id
      WHERE p.responsavel_id = $1${dateFilter}
      ORDER BY COALESCE(p.data_conclusao, p.data_entrada) DESC
    `, params);

    const grupos = { aguardando: [], em_andamento: [], concluido: [], cancelado: [] };
    // O status interno é 'andamento'; a tela espera o grupo 'em_andamento'.
    result.rows.forEach(p => {
      if (p.status === 'concluido') return;
      const chave = p.status === 'andamento' ? 'em_andamento' : p.status;
      if (grupos[chave]) grupos[chave].push(p);
    });

    // O grupo "concluido" vem do HISTÓRICO (ação CONCLUSAO feita por este usuário
    // no período), igual ao Dashboard/Relatórios: assim a produtividade de quem
    // executou continua aparecendo mesmo depois que a Fila de Conferência passa
    // o protocolo para outro registrador. Uma linha por conclusão.
    // (id = id da linha do histórico, para a chave React ser única.)
    const hParams = [req.user.id];
    let hFilter = '';
    // historico.created_at é timestamp SEM fuso gravado no fuso da sessão do banco
    // (UTC nos servidores): ::timestamptz o interpreta nesse fuso e AT TIME ZONE
    // devolve o relógio de Manaus. (A forma antiga "created_at AT TIME ZONE
    // 'America/Manaus'", usada em outras rotas, joga as conclusões feitas depois
    // das 16h de Manaus para o dia seguinte.)
    const dia = "(h.created_at::timestamptz AT TIME ZONE 'America/Manaus')";
    if (periodo === 'hoje') {
      hFilter = ` AND ${dia}::date = (NOW() AT TIME ZONE 'America/Manaus')::date`;
    } else if (periodo === 'semana') {
      hFilter = ` AND ${dia} >= date_trunc('week', NOW() AT TIME ZONE 'America/Manaus')`;
    } else if (periodo === 'mes') {
      hFilter = ` AND ${dia} >= date_trunc('month', NOW() AT TIME ZONE 'America/Manaus')`;
    } else if (data_inicio && data_fim) {
      hParams.push(data_inicio, data_fim);
      hFilter = ` AND ${dia}::date >= $2::date AND ${dia}::date <= $3::date`;
    }
    const concluidos = await pool.query(`
      SELECT h.id, p.id as protocolo_id, p.numero, 'concluido' as status, p.data_entrada, p.data_vencimento,
             ${dia}::date::text as data_conclusao, s.nome as servico_nome
      FROM historico h
      JOIN protocolos p ON p.id = h.protocolo_id
      JOIN servicos s ON p.servico_id = s.id
      WHERE h.acao = 'CONCLUSAO' AND h.usuario_id = $1${hFilter}
      ORDER BY h.created_at DESC
    `, hParams);
    grupos.concluido = concluidos.rows;

    const total = Object.values(grupos).reduce((n, g) => n + g.length, 0);
    res.json({ total, grupos });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Buscar protocolo por ID
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    let query = `
      SELECT p.*, s.nome as servico_nome, s.prazo, s.tipo_prazo,
             u.nome as responsavel_nome, u.email as responsavel_email,
             u.cargo as responsavel_cargo, u.setor as responsavel_setor,
             d.nome as devolvido_por_nome
      FROM protocolos p
      JOIN servicos s ON p.servico_id = s.id
      JOIN usuarios u ON p.responsavel_id = u.id
      LEFT JOIN usuarios d ON p.devolvido_por_id = d.id
      WHERE p.id = $1
    `;

    const params = [id];

    if (req.user.cargo === 'Registrador') {
      query += ' AND p.responsavel_id = $2';
      params.push(req.user.id);
    }

    const result = await pool.query(query, params);

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }

    const protocolo = result.rows[0];

    const notasResult = await pool.query(`
      SELECT n.*, u.nome as usuario_nome, u.cargo as usuario_cargo, u.setor as usuario_setor
      FROM protocolo_notas n
      LEFT JOIN usuarios u ON n.usuario_id = u.id
      WHERE n.protocolo_id = $1
      ORDER BY n.created_at DESC
    `, [id]);

    const historicoResult = await pool.query(`
      SELECT h.*, u.nome as usuario_nome, u.email as usuario_email,
             u.cargo as usuario_cargo, u.setor as usuario_setor
      FROM historico h
      LEFT JOIN usuarios u ON h.usuario_id = u.id
      WHERE h.protocolo_id = $1
      ORDER BY h.created_at DESC
    `, [id]);

    protocolo.notas = notasResult.rows;
    protocolo.historico = historicoResult.rows;

    res.json(protocolo);
  } catch (error) {
    console.error('Erro ao buscar protocolo:', error);
    res.status(500).json({ message: 'Erro ao buscar protocolo' });
  }
});

// Criar novo protocolo
router.post('/', authMiddleware, async (req, res) => {
  try {
    const { numero, servico_id, responsavel_id, data_entrada, observacoes, tem_orcamento, orcamento_valor, prioridade, status, nome_cliente } = req.body;

    if (!numero || !servico_id || !responsavel_id || !data_entrada) {
      return res.status(400).json({ message: 'Campos obrigatórios faltando' });
    }

    if (req.user.cargo === 'Registrador' && responsavel_id != req.user.id) {
      return res.status(403).json({ message: 'Você só pode criar protocolos para si mesmo' });
    }

    const existente = await pool.query(`
      SELECT p.id, p.status, p.responsavel_id, u.nome as responsavel_nome
      FROM protocolos p
      JOIN usuarios u ON p.responsavel_id = u.id
      WHERE p.numero = $1
    `, [numero]);

    if (existente.rows.length > 0) {
      const p = existente.rows[0];
      if (p.status.toLowerCase() === 'aguardando') {
        return res.status(409).json({
          code: 'PROTOCOLO_AGUARDANDO',
          message: `Este protocolo já está na fila aguardando um registrador.`,
          protocolo_id: p.id,
          responsavel_nome: p.responsavel_nome,
          status: p.status,
        });
      }
      if (p.status.toLowerCase() === 'concluido') {
        return res.status(409).json({
          code: 'PROTOCOLO_CONCLUIDO',
          message: `Este protocolo já está concluído pelo registrador ${p.responsavel_nome}. Deseja reabri-lo?`,
          protocolo_id: p.id,
          responsavel_nome: p.responsavel_nome,
          status: p.status,
        });
      }
      return res.status(409).json({
        code: 'PROTOCOLO_EM_ANDAMENTO',
        message: `Este protocolo já existe e está em andamento com o registrador ${p.responsavel_nome}. Para usá-lo, peça que seja transferido.`,
        protocolo_id: p.id,
        responsavel_nome: p.responsavel_nome,
        status: p.status,
      });
    }

    const servicoResult = await pool.query('SELECT prazo, tipo_prazo FROM servicos WHERE id = $1', [servico_id]);
    if (servicoResult.rows.length === 0) {
      return res.status(404).json({ message: 'Serviço não encontrado' });
    }

    const servico = servicoResult.rows[0];
    const data_vencimento = await calcularDataVencimento(data_entrada, servico.prazo, servico.tipo_prazo);

    const valorOrcamento = (tem_orcamento && orcamento_valor) ? parseFloat(orcamento_valor) : null;
    const prioridadeVal = prioridade ? parseInt(prioridade) : 2;
    const statusVal = status || 'andamento';

    const result = await pool.query(
      `INSERT INTO protocolos (numero, servico_id, responsavel_id, data_entrada, data_vencimento, prazo_base_data, observacoes, tem_orcamento, orcamento_valor, prioridade, status)
       VALUES ($1, $2, $3, $4, $5, $4, $6, $7, $8, $9, $10)
       RETURNING *`,
      [numero, servico_id, responsavel_id, data_entrada, data_vencimento, observacoes || nome_cliente || null, !!tem_orcamento, valorOrcamento, prioridadeVal, statusVal]
    );

    const userResult = await pool.query('SELECT nome, setor FROM usuarios WHERE id = $1', [responsavel_id]);
    const userSetor = userResult.rows[0]?.setor;

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
      [result.rows[0].id, req.user.id, 'CRIACAO', `Protocolo criado por ${req.user.email}${userSetor ? ` - Setor: ${userSetor}` : ''}${valorOrcamento ? ` - Orçamento: R$ ${valorOrcamento.toFixed(2)}` : ''}`]
    );

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Erro ao criar protocolo:', error);
    res.status(500).json({ message: 'Erro ao criar protocolo' });
  }
});

// Atualizar protocolo
router.put('/:id', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { numero, responsavel_id, observacoes, status, tem_orcamento, orcamento_valor, orcamento_pago, prioridade, servico_id, data_entrada } = req.body;

    if (req.user.cargo === 'Registrador' || req.user.cargo === 'Atendente') {
      const checkProtocolo = await pool.query('SELECT responsavel_id FROM protocolos WHERE id = $1', [id]);

      if (checkProtocolo.rows.length === 0) {
        return res.status(404).json({ message: 'Protocolo não encontrado' });
      }

      if (checkProtocolo.rows[0].responsavel_id != req.user.id) {
        return res.status(403).json({ message: 'Você só pode editar seus próprios protocolos' });
      }

      if (responsavel_id && responsavel_id != req.user.id) {
        return res.status(403).json({ message: 'Você não pode transferir protocolos para outros usuários' });
      }
    }

    let query = 'UPDATE protocolos SET ';
    const params = [];
    let paramCount = 1;
    const updates = [];

    if (numero !== undefined) {
      const duplicado = await pool.query('SELECT id FROM protocolos WHERE numero = $1 AND id != $2', [numero, id]);
      if (duplicado.rows.length > 0) {
        return res.status(409).json({ message: `Já existe outro protocolo com o número ${numero}.` });
      }
      updates.push(`numero = $${paramCount}`);
      params.push(numero);
      paramCount++;
    }

    // Estado atual: base para decidir se esta edição inicia uma nova execução de
    // serviço (novo prazo) ou é uma alteração comum (prazo intocado).
    const atualRes = await pool.query(
      'SELECT status, servico_id, data_entrada, prazo_base_data, responsavel_id FROM protocolos WHERE id = $1',
      [id]
    );
    if (atualRes.rows.length === 0) {
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }
    const atual = atualRes.rows[0];

    // statusFinal começa como o status enviado pelo cliente (pode ser undefined,
    // já que o modal de editar sempre envia o status atual, mesmo quando só o
    // responsável mudou - não dá pra confiar em "status === undefined" sozinho).
    let statusFinal = status;

    if (responsavel_id) {
      const statusAtual = atual.status;
      const responsavelMudou = Number(atual.responsavel_id) !== Number(responsavel_id);
      const statusNaoFoiAlteradoPeloUsuario = status === undefined || status === statusAtual;

      // Reatribuir o responsável de um protocolo que ainda está "aguardando" na
      // fila já o coloca "em andamento" com o novo responsável (mesma regra do
      // /transferir) - a menos que o usuário tenha explicitamente escolhido
      // outro status na mesma edição.
      if (responsavelMudou && statusNaoFoiAlteradoPeloUsuario && statusAtual === 'aguardando') {
        statusFinal = 'andamento';
      }

      updates.push(`responsavel_id = $${paramCount}`);
      params.push(responsavel_id);
      paramCount++;

      // Reatribuir limpa o sinalizador de "devolvido para coordenação" e a
      // etiqueta de situação (ex: "fechamento/digitalização"), já que alguém
      // assumiu o protocolo de novo.
      updates.push(`devolvido_por_id = NULL`, `devolvido_em = NULL`, `situacao = NULL`);
    }

    // ---- Serviço, data de entrada e PRAZO ----
    // O modal de edição envia sempre servico_id e data_entrada, mesmo sem mudança:
    // só mexe no prazo quando algo relevante realmente mudou.
    //  - nova execução (sai de aguardando/concluído para andamento, ou o serviço
    //    muda em andamento): o prazo conta de HOJE (America/Manaus);
    //  - serviço/entrada mudou mas o protocolo ainda não foi puxado/distribuído
    //    (a data-base ainda é a própria entrada): recalcula a partir da entrada;
    //  - qualquer outra edição (observações, orçamento, status comum, troca de
    //    responsável em andamento): vencimento e data-base ficam como estão.
    let prazoNovo = null; // { dataBase, vencimento } quando o prazo é recalculado
    let descricaoPrazo = '';
    {
      const entradaAtualISO = paraDataISO(atual.data_entrada);
      const servicoMudou = servico_id !== undefined && Number(servico_id) !== Number(atual.servico_id);
      const entradaMudou = data_entrada !== undefined && paraDataISO(data_entrada) !== entradaAtualISO;
      const novaExecucao = iniciaNovaExecucao({
        statusAtual: atual.status,
        statusNovo: statusFinal || atual.status,
        servicoAtualId: atual.servico_id,
        servicoNovoId: servico_id,
      });
      const baseEhEntrada = !atual.prazo_base_data || paraDataISO(atual.prazo_base_data) === entradaAtualISO;

      let dataBase = null;
      if (novaExecucao) {
        dataBase = hojeManaus();
      } else if ((servicoMudou || entradaMudou) && baseEhEntrada) {
        dataBase = paraDataISO(data_entrada !== undefined ? data_entrada : atual.data_entrada);
      }

      if (dataBase) {
        const servicoIdCalculo = servico_id !== undefined ? servico_id : atual.servico_id;
        const servicoResult = await pool.query('SELECT prazo, tipo_prazo FROM servicos WHERE id = $1', [servicoIdCalculo]);
        if (servicoResult.rows.length === 0) {
          return res.status(404).json({ message: 'Serviço não encontrado' });
        }
        const servico = servicoResult.rows[0];
        const vencimento = await calcularDataVencimento(dataBase, servico.prazo, servico.tipo_prazo);
        prazoNovo = { dataBase, vencimento };
        if (novaExecucao) {
          descricaoPrazo = vencimento
            ? ` - prazo iniciado em ${formatarDataBR(dataBase)}, vencimento ${formatarDataBR(vencimento)}`
            : ` - serviço sem prazo definido (iniciado em ${formatarDataBR(dataBase)})`;
        }
      }
    }

    if (servico_id !== undefined) {
      updates.push(`servico_id = $${paramCount}`);
      params.push(servico_id);
      paramCount++;
    }

    if (data_entrada !== undefined) {
      updates.push(`data_entrada = $${paramCount}`);
      params.push(data_entrada);
      paramCount++;
    }

    if (prazoNovo) {
      updates.push(`data_vencimento = $${paramCount}`);
      params.push(prazoNovo.vencimento);
      paramCount++;
      updates.push(`prazo_base_data = $${paramCount}`);
      params.push(prazoNovo.dataBase);
      paramCount++;
    }

    if (observacoes !== undefined) {
      updates.push(`observacoes = $${paramCount}`);
      params.push(observacoes);
      paramCount++;
    }

    if (statusFinal) {
      const statusValidos = ['aguardando', 'andamento', 'concluido', 'concluido_parcial', 'cancelado'];
      if (!statusValidos.includes(statusFinal)) {
        return res.status(400).json({ message: `Status inválido: "${statusFinal}". Use um de: ${statusValidos.join(', ')}.` });
      }
      updates.push(`status = $${paramCount}`);
      params.push(statusFinal);
      paramCount++;

      if (statusFinal === 'concluido') {
        updates.push(`data_conclusao = $${paramCount}`);
        params.push(hojeManaus());
        paramCount++;
      }
    }

    if (tem_orcamento !== undefined) {
      updates.push(`tem_orcamento = $${paramCount}`);
      params.push(!!tem_orcamento);
      paramCount++;
    }

    if (orcamento_valor !== undefined) {
      updates.push(`orcamento_valor = $${paramCount}`);
      params.push(orcamento_valor ? parseFloat(orcamento_valor) : null);
      paramCount++;
    }

    if (orcamento_pago !== undefined) {
      updates.push(`orcamento_pago = $${paramCount}`);
      params.push(!!orcamento_pago);
      paramCount++;
    }

    if (prioridade !== undefined) {
      updates.push(`prioridade = $${paramCount}`);
      params.push(parseInt(prioridade));
      paramCount++;
    }

    if (updates.length === 0) {
      return res.status(400).json({ message: 'Nenhum campo para atualizar' });
    }

    query += updates.join(', ') + ` WHERE id = $${paramCount} RETURNING *`;
    params.push(id);

    const result = await pool.query(query, params);

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
      [id, req.user.id, 'ATUALIZACAO', `Protocolo atualizado por ${req.user.email}${descricaoPrazo}`]
    );

    // Saiu de 'concluido' por esta edição: cancela a conferência pendente.
    if (atual.status === 'concluido' && result.rows[0].status !== 'concluido') {
      await cancelarConferenciaPendente(pool, id, req.user.id, `status alterado para "${result.rows[0].status}" na edição do protocolo`);
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Erro ao atualizar protocolo:', error);
    res.status(500).json({ message: 'Erro ao atualizar protocolo' });
  }
});

// ADICIONAR NOTA ao protocolo
router.post('/:id/notas', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { nota } = req.body;

    if (!nota || !nota.trim()) {
      return res.status(400).json({ message: 'Nota não pode estar vazia' });
    }

    let checkQuery = 'SELECT id, numero, responsavel_id FROM protocolos WHERE id = $1';
    const checkParams = [id];

    if (req.user.cargo === 'Registrador') {
      checkQuery += ' AND responsavel_id = $2';
      checkParams.push(req.user.id);
    }

    const protocoloCheck = await pool.query(checkQuery, checkParams);

    if (protocoloCheck.rows.length === 0) {
      return res.status(404).json({ message: 'Protocolo não encontrado ou sem permissão' });
    }

    const result = await pool.query(
      `INSERT INTO protocolo_notas (protocolo_id, usuario_id, nota)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [id, req.user.id, nota]
    );

    const notaCompleta = await pool.query(`
      SELECT n.*, u.nome as usuario_nome, u.cargo as usuario_cargo, u.setor as usuario_setor
      FROM protocolo_notas n
      LEFT JOIN usuarios u ON n.usuario_id = u.id
      WHERE n.id = $1
    `, [result.rows[0].id]);

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
      [id, req.user.id, 'NOTA_ADICIONADA', `Nota adicionada por ${req.user.email}: "${nota.substring(0, 50)}${nota.length > 50 ? '...' : ''}"`]
    );

    res.status(201).json(notaCompleta.rows[0]);
  } catch (error) {
    console.error('Erro ao adicionar nota:', error);
    res.status(500).json({ message: 'Erro ao adicionar nota' });
  }
});

// LISTAR NOTAS do protocolo
router.get('/:id/notas', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    let checkQuery = 'SELECT id FROM protocolos WHERE id = $1';
    const checkParams = [id];

    if (req.user.cargo === 'Registrador') {
      checkQuery += ' AND responsavel_id = $2';
      checkParams.push(req.user.id);
    }

    const protocoloCheck = await pool.query(checkQuery, checkParams);

    if (protocoloCheck.rows.length === 0) {
      return res.status(404).json({ message: 'Protocolo não encontrado ou sem permissão' });
    }

    const result = await pool.query(`
      SELECT n.*, u.nome as usuario_nome, u.cargo as usuario_cargo, u.setor as usuario_setor
      FROM protocolo_notas n
      LEFT JOIN usuarios u ON n.usuario_id = u.id
      WHERE n.protocolo_id = $1
      ORDER BY n.created_at DESC
    `, [id]);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar notas:', error);
    res.status(500).json({ message: 'Erro ao buscar notas' });
  }
});

// BUSCAR HISTÓRICO do protocolo
router.get('/:id/historico', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    let checkQuery = 'SELECT id FROM protocolos WHERE id = $1';
    const checkParams = [id];

    if (req.user.cargo === 'Registrador') {
      checkQuery += ' AND responsavel_id = $2';
      checkParams.push(req.user.id);
    }

    const protocoloCheck = await pool.query(checkQuery, checkParams);

    if (protocoloCheck.rows.length === 0) {
      return res.status(404).json({ message: 'Protocolo não encontrado ou sem permissão' });
    }

    const result = await pool.query(`
      SELECT h.*, u.nome as usuario_nome, u.email as usuario_email,
             u.cargo as usuario_cargo, u.setor as usuario_setor
      FROM historico h
      LEFT JOIN usuarios u ON h.usuario_id = u.id
      WHERE h.protocolo_id = $1
      ORDER BY h.created_at DESC
    `, [id]);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar histórico:', error);
    res.status(500).json({ message: 'Erro ao buscar histórico' });
  }
});

// Excluir protocolo
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    const pRes = await pool.query('SELECT id, status, numero, responsavel_id FROM protocolos WHERE id = $1', [id]);
    if (pRes.rows.length === 0) {
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }

    const p = pRes.rows[0];

    if ((req.user.cargo === 'Registrador' || req.user.cargo === 'Atendente') && p.responsavel_id != req.user.id) {
      return res.status(403).json({ message: 'Você só pode cancelar seus próprios protocolos' });
    }

    if (p.status === 'cancelado') {
      return res.json({ ok: true, message: 'Protocolo já está cancelado' });
    }

    await pool.query(`UPDATE protocolos SET status = 'cancelado' WHERE id = $1`, [id]);

    if (p.status === 'concluido') {
      await cancelarConferenciaPendente(pool, id, req.user.id, 'protocolo cancelado');
    }

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
      [id, req.user.id, 'CANCELAMENTO', `Protocolo ${p.numero} cancelado por ${req.user.email}`]
    );

    res.json({ ok: true });
  } catch (error) {
    console.error('Erro ao cancelar protocolo:', error);
    res.status(500).json({ message: 'Erro ao excluir protocolo' });
  }
});

// Adicionar serviço
router.post('/:id/adicionar-servico', authMiddleware, async (req, res) => {
  const { id } = req.params;
  const { servico_id, renovarPrazo } = req.body;

  const client = await pool.connect();
  try {
    if (!servico_id) {
      return res.status(400).json({ message: 'servico_id é obrigatório' });
    }

    await client.query('BEGIN');

    const protocoloRes = await client.query(
      'SELECT id, numero, status, data_entrada, data_vencimento, responsavel_id FROM protocolos WHERE id = $1',
      [id]
    );

    if (protocoloRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }

    const protocolo = protocoloRes.rows[0];

    if (req.user.cargo === 'Registrador' && protocolo.responsavel_id != req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ message: 'Você só pode adicionar serviços aos seus próprios protocolos' });
    }

    if (protocolo.status === 'cancelado') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Não é possível adicionar serviço em protocolo cancelado.' });
    }

    if (protocolo.status === 'concluido' || protocolo.status === 'concluido_parcial') {
      await client.query(
        `UPDATE protocolos
         SET status = 'andamento', data_conclusao = NULL
         WHERE id = $1`,
        [id]
      );

      await client.query(
        'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
        [id, req.user.id, 'REABERTURA', `Protocolo reaberto automaticamente ao adicionar novo serviço por ${req.user.email}`]
      );

      if (protocolo.status === 'concluido') {
        await cancelarConferenciaPendente(client, id, req.user.id, 'protocolo reaberto ao adicionar novo serviço');
      }

      protocolo.status = 'andamento';
    }

    const servicoRes = await client.query('SELECT id, nome, prazo, tipo_prazo FROM servicos WHERE id = $1', [servico_id]);
    if (servicoRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Serviço não encontrado' });
    }
    const servico = servicoRes.rows[0];

    await client.query(
      `INSERT INTO protocolo_servicos (protocolo_id, servico_id, adicionado_por)
       VALUES ($1, $2, $3)`,
      [id, servico_id, req.user.id]
    );

    let novaData = protocolo.data_vencimento
      ? paraDataISO(protocolo.data_vencimento)
      : null;

    if (renovarPrazo) {
      const hoje = hojeManaus();
      const recalculada = await calcularDataVencimento(
        hoje,
        servico.prazo,
        servico.tipo_prazo,
        client
      );

      let adotouRecalculo = false;
      if (recalculada === null || novaData === null) {
        // Novo serviço sem prazo, ou protocolo ainda sem data de vencimento:
        // adota o resultado do recálculo (que pode ser null, quando o serviço é "sem prazo").
        novaData = recalculada;
        adotouRecalculo = true;
      } else if (recalculada > novaData) {
        // Datas ISO (YYYY-MM-DD) comparam corretamente como texto.
        novaData = recalculada;
        adotouRecalculo = true;
      }
      if (adotouRecalculo) {
        // O vencimento passou a vir do novo serviço: a data-base é hoje.
        await client.query('UPDATE protocolos SET data_vencimento = $1, prazo_base_data = $2 WHERE id = $3', [novaData, hoje, id]);
      }
    }

    await client.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
      [
        id,
        req.user.id,
        'ADICIONAR_SERVICO',
        renovarPrazo
          ? `Serviço "${servico.nome}" adicionado com renovação de prazo. Novo vencimento: ${novaData || 'sem prazo definido'}`
          : `Serviço "${servico.nome}" adicionado mantendo prazo (${novaData || 'sem prazo definido'})`,
      ]
    );

    await client.query('COMMIT');

    res.json({
      success: true,
      message: 'Serviço adicionado com sucesso!',
      data_vencimento: novaData,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Erro ao adicionar serviço:', err);
    res.status(500).json({ message: 'Erro ao adicionar serviço' });
  } finally {
    client.release();
  }
});

// Concluir parcialmente (conta produtividade, protocolo fica disponível para novo serviço)
router.patch('/:id/concluir-parcial', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    if (req.user.cargo === 'Registrador') {
      const check = await pool.query('SELECT responsavel_id FROM protocolos WHERE id = $1', [id]);
      if (check.rows.length === 0) return res.status(404).json({ message: 'Protocolo não encontrado' });
      if (check.rows[0].responsavel_id != req.user.id)
        return res.status(403).json({ message: 'Você só pode concluir seus próprios protocolos' });
    }

    const result = await pool.query(
      `UPDATE protocolos SET status = 'concluido_parcial', data_conclusao = $2
       WHERE id = $1 AND status = 'andamento' RETURNING *`,
      [id, hojeManaus()]
    );

    if (result.rows.length === 0)
      return res.status(404).json({ message: 'Protocolo não encontrado ou não está em andamento' });

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
      [id, req.user.id, 'CONCLUSAO', `Conclusão parcial por ${req.user.email}`]
    );

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Erro ao concluir parcialmente:', error);
    res.status(500).json({ message: 'Erro ao concluir parcialmente' });
  }
});

// Concluir protocolo
router.patch('/:id/concluir', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    if (req.user.cargo === 'Registrador') {
      const checkProtocolo = await pool.query('SELECT responsavel_id FROM protocolos WHERE id = $1', [id]);

      if (checkProtocolo.rows.length === 0) {
        return res.status(404).json({ message: 'Protocolo não encontrado' });
      }

      if (checkProtocolo.rows[0].responsavel_id != req.user.id) {
        return res.status(403).json({ message: 'Você só pode concluir seus próprios protocolos' });
      }
    }

    const result = await pool.query(
      `UPDATE protocolos
       SET status = 'concluido', data_conclusao = $2
       WHERE id = $1 AND status = 'andamento'
       RETURNING *`,
      [id, hojeManaus()]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Protocolo não encontrado ou já concluído' });
    }

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
      [id, req.user.id, 'CONCLUSAO', `Protocolo concluído por ${req.user.email}`]
    );

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Erro ao concluir protocolo:', error);
    res.status(500).json({ message: 'Erro ao concluir protocolo' });
  }
});

// ============================================================
// RELATÓRIO FINANCEIRO
// ============================================================
router.get('/financeiro/relatorio', authMiddleware, async (req, res) => {
  try {
    if (req.user.cargo === 'Registrador') {
      return res.status(403).json({ message: 'Sem permissão para acessar relatório financeiro' });
    }

    const { data_inicio, data_fim, responsavel_id, pago } = req.query;

    let whereClause = 'WHERE p.tem_orcamento = true';
    const params = [];
    let paramCount = 1;

    if (data_inicio) {
      whereClause += ` AND p.data_entrada >= $${paramCount}`;
      params.push(data_inicio);
      paramCount++;
    }

    if (data_fim) {
      whereClause += ` AND p.data_entrada <= $${paramCount}`;
      params.push(data_fim);
      paramCount++;
    }

    if (responsavel_id) {
      whereClause += ` AND p.responsavel_id = $${paramCount}`;
      params.push(responsavel_id);
      paramCount++;
    }

    if (pago !== undefined && pago !== '') {
      whereClause += ` AND p.orcamento_pago = $${paramCount}`;
      params.push(pago === 'true');
      paramCount++;
    }

    const protocolos = await pool.query(`
      SELECT
        p.id, p.numero, p.status, p.data_entrada, p.data_vencimento, p.data_conclusao,
        p.tem_orcamento, p.orcamento_valor, p.orcamento_pago, p.observacoes,
        s.nome as servico_nome,
        u.nome as responsavel_nome, u.setor as responsavel_setor
      FROM protocolos p
      JOIN servicos s ON p.servico_id = s.id
      JOIN usuarios u ON p.responsavel_id = u.id
      ${whereClause}
      ORDER BY p.data_entrada DESC
    `, params);

    const totais = await pool.query(`
      SELECT
        COUNT(*) as total_protocolos,
        COALESCE(SUM(orcamento_valor), 0) as total_geral,
        COALESCE(SUM(CASE WHEN orcamento_pago = true THEN orcamento_valor ELSE 0 END), 0) as total_recebido,
        COALESCE(SUM(CASE WHEN orcamento_pago = false THEN orcamento_valor ELSE 0 END), 0) as total_a_receber,
        COUNT(CASE WHEN orcamento_pago = true THEN 1 END) as qtd_pagos,
        COUNT(CASE WHEN orcamento_pago = false THEN 1 END) as qtd_pendentes
      FROM protocolos p
      ${whereClause}
    `, params);

    const porResponsavel = await pool.query(`
      SELECT
        u.nome as responsavel_nome,
        u.setor as responsavel_setor,
        COUNT(*) as total_protocolos,
        COALESCE(SUM(p.orcamento_valor), 0) as total_valor,
        COALESCE(SUM(CASE WHEN p.orcamento_pago = true THEN p.orcamento_valor ELSE 0 END), 0) as total_recebido,
        COALESCE(SUM(CASE WHEN p.orcamento_pago = false THEN p.orcamento_valor ELSE 0 END), 0) as total_pendente
      FROM protocolos p
      JOIN usuarios u ON p.responsavel_id = u.id
      ${whereClause}
      GROUP BY u.id, u.nome, u.setor
      ORDER BY total_valor DESC
    `, params);

    res.json({
      protocolos: protocolos.rows,
      totais: totais.rows[0],
      por_responsavel: porResponsavel.rows,
    });
  } catch (error) {
    console.error('Erro ao gerar relatório financeiro:', error);
    res.status(500).json({ message: 'Erro ao gerar relatório financeiro' });
  }
});

// Dashboard
router.get('/dashboard/stats', authMiddleware, async (req, res) => {
  try {
    let whereClause = '';
    const params = [];

    // Registrador só vê os próprios; demais cargos podem filtrar por responsável (?responsavel_id=)
    const filtroResponsavelId = req.user.cargo === 'Registrador'
      ? req.user.id
      : (req.query.responsavel_id ? parseInt(req.query.responsavel_id, 10) || null : null);

    if (filtroResponsavelId) {
      whereClause = 'WHERE responsavel_id = $1';
      params.push(filtroResponsavelId);
    }

    // Ativos, atrasados, vencendo e valor a receber (estado atual do protocolo)
    const stats = await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'andamento') as ativos,
        COUNT(*) FILTER (WHERE status = 'andamento' AND data_vencimento < CURRENT_DATE) as atrasados,
        COUNT(*) FILTER (WHERE status = 'andamento' AND data_vencimento BETWEEN CURRENT_DATE AND CURRENT_DATE + 3) as vencendo,
        COALESCE(SUM(orcamento_valor) FILTER (WHERE tem_orcamento = true AND orcamento_pago = false), 0) as valor_a_receber
      FROM protocolos
      ${whereClause}
    `, params);

    // Concluídos no período: usa historico para preservar produtividade mesmo se protocolo for reaberto
    const { mes, ano, data_inicio, data_fim } = req.query;
    const histParams = [];
    const histConditions = [`h.acao = 'CONCLUSAO'`];

    if (filtroResponsavelId) {
      histParams.push(filtroResponsavelId);
      histConditions.push(`h.usuario_id = $${histParams.length}`);
    }

    if (data_inicio && data_fim) {
      histParams.push(data_inicio);
      histConditions.push(`(h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date >= $${histParams.length}`);
      histParams.push(data_fim);
      histConditions.push(`(h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date <= $${histParams.length}`);
    } else if (mes && ano) {
      histParams.push(parseInt(mes));
      histConditions.push(`EXTRACT(MONTH FROM h.created_at::timestamptz AT TIME ZONE 'America/Manaus') = $${histParams.length}`);
      histParams.push(parseInt(ano));
      histConditions.push(`EXTRACT(YEAR FROM h.created_at::timestamptz AT TIME ZONE 'America/Manaus') = $${histParams.length}`);
    } else {
      histConditions.push(`EXTRACT(MONTH FROM h.created_at::timestamptz AT TIME ZONE 'America/Manaus') = EXTRACT(MONTH FROM CURRENT_TIMESTAMP AT TIME ZONE 'America/Manaus')`);
      histConditions.push(`EXTRACT(YEAR FROM h.created_at::timestamptz AT TIME ZONE 'America/Manaus') = EXTRACT(YEAR FROM CURRENT_TIMESTAMP AT TIME ZONE 'America/Manaus')`);
    }

    const concluidos = await pool.query(`
      SELECT COUNT(*)::int as concluidos_mes
      FROM historico h
      WHERE ${histConditions.join(' AND ')}
    `, histParams);

    res.json({
      ...stats.rows[0],
      concluidos_mes: concluidos.rows[0].concluidos_mes,
    });
  } catch (error) {
    console.error('Erro ao buscar estatísticas:', error);
    res.status(500).json({ message: 'Erro ao buscar estatísticas' });
  }
});

// Transferir responsável - é também a rota da PUXADA (pela fila) e da DISTRIBUIÇÃO.
//
// Prazo: quando a transferência inicia uma nova execução de serviço (protocolo
// sai de aguardando/concluído para andamento, ou o serviço executado muda), o
// prazo passa a contar de HOJE (America/Manaus) - ver services/prazo-service.js.
// Trocar só o responsável de um protocolo que já está em andamento no mesmo
// serviço NÃO renova o prazo, e repetir a requisição também não (a segunda
// chamada já encontra o protocolo em andamento).
router.post('/:id/transferir', authMiddleware, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { novo_responsavel_id, servico_id } = req.body;

    if (!novo_responsavel_id) {
      return res.status(400).json({ message: 'Novo responsável é obrigatório' });
    }

    await client.query('BEGIN');

    // O núcleo (services/transferencia-service.js) roda dentro desta transação.
    const resultado = await transferirProtocolo(client, {
      protocoloId: id,
      novoResponsavelId: novo_responsavel_id,
      servicoId: servico_id,
      usuarioId: req.user.id,
    });

    await client.query('COMMIT');

    res.json({
      message: 'Protocolo transferido com sucesso',
      novo_prazo: resultado.novo_prazo,
      prazo_base_data: resultado.prazo_base_data,
      data_vencimento: resultado.data_vencimento,
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Erro ao transferir protocolo:', error);
    res.status(500).json({ message: 'Erro ao transferir protocolo' });
  } finally {
    client.release();
  }
});

// Registrador devolve o protocolo para um supervisor/coordenador
router.post('/:id/devolver', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { novo_responsavel_id } = req.body;

    if (req.user.cargo !== 'Registrador') {
      return res.status(403).json({ message: 'Apenas registradores podem devolver protocolos para a coordenação' });
    }
    if (!novo_responsavel_id) {
      return res.status(400).json({ message: 'Selecione para quem devolver o protocolo.' });
    }

    const protocolo = await pool.query('SELECT id, numero, responsavel_id, status FROM protocolos WHERE id = $1', [id]);
    if (!protocolo.rows.length) {
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }
    const p = protocolo.rows[0];

    if (p.responsavel_id != req.user.id) {
      return res.status(403).json({ message: 'Você só pode devolver seus próprios protocolos' });
    }
    if (!['andamento', 'concluido', 'concluido_parcial'].includes(p.status)) {
      return res.status(400).json({ message: 'Só é possível devolver protocolos em andamento ou concluídos' });
    }

    const destino = await pool.query(
      "SELECT id, nome FROM usuarios WHERE id = $1 AND ativo = true AND cargo IN ('Supervisor', 'Coordenador')",
      [novo_responsavel_id]
    );
    if (!destino.rows.length) {
      return res.status(404).json({ message: 'Selecione um supervisor ou coordenador válido.' });
    }

    await pool.query(
      'UPDATE protocolos SET responsavel_id = $1, devolvido_por_id = $2, devolvido_em = NOW(), updated_at = NOW() WHERE id = $3',
      [novo_responsavel_id, req.user.id, id]
    );

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at) VALUES ($1, $2, $3, $4, NOW())',
      [id, req.user.id, 'devolucao', `Protocolo ${p.numero} devolvido por ${req.user.nome || req.user.email} para ${destino.rows[0].nome}`]
    );

    res.json({ message: 'Protocolo devolvido com sucesso' });
  } catch (error) {
    console.error('Erro ao devolver protocolo:', error);
    res.status(500).json({ message: 'Erro ao devolver protocolo' });
  }
});

// Transfere o protocolo para o setor Arquivo: acha automaticamente o usuário
// cadastrado com setor = 'Arquivo' e troca o serviço para
// "fechamento/digitalização". A coluna "situacao" é só uma etiqueta visual -
// o status interno (andamento/aguardando/concluido/...) não muda de família,
// só reabre se estava concluído.
router.post('/:id/transferir-arquivo', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    if (!['Registrador', 'Supervisor', 'Coordenador'].includes(req.user.cargo)) {
      return res.status(403).json({ message: 'Você não pode transferir protocolos para o Arquivo' });
    }

    const protocolo = await pool.query(
      'SELECT id, numero, responsavel_id, status, servico_id, data_entrada FROM protocolos WHERE id = $1',
      [id]
    );
    if (!protocolo.rows.length) {
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }
    const p = protocolo.rows[0];

    if (req.user.cargo === 'Registrador' && p.responsavel_id != req.user.id) {
      return res.status(403).json({ message: 'Você só pode transferir seus próprios protocolos' });
    }
    if (!['andamento', 'aguardando', 'concluido', 'concluido_parcial'].includes(p.status)) {
      return res.status(400).json({ message: 'Não é possível transferir este protocolo para o Arquivo' });
    }

    const arquivoUser = await pool.query(
      "SELECT id, nome FROM usuarios WHERE setor = 'Arquivo' AND ativo = true ORDER BY id LIMIT 1"
    );
    if (!arquivoUser.rows.length) {
      return res.status(404).json({ message: 'Nenhum usuário cadastrado no setor Arquivo. Cadastre um em Funcionários.' });
    }
    const destino = arquivoUser.rows[0];

    const servicoArquivo = await pool.query(
      'SELECT id, prazo, tipo_prazo FROM servicos WHERE LOWER(nome) = LOWER($1) AND ativo = true LIMIT 1',
      ['fechamento/digitalização']
    );
    if (!servicoArquivo.rows.length) {
      return res.status(404).json({ message: 'Serviço "fechamento/digitalização" não encontrado. Cadastre-o em Tipos de Serviço.' });
    }
    const s = servicoArquivo.rows[0];

    const responsavelAtual = await pool.query('SELECT nome FROM usuarios WHERE id = $1', [p.responsavel_id]);
    // Requisição repetida: já está no Arquivo, no mesmo serviço e em andamento -
    // não reinicia o prazo que já foi iniciado.
    if (p.status === 'andamento' && Number(p.servico_id) === Number(s.id) && Number(p.responsavel_id) === Number(destino.id)) {
      return res.json({ message: 'Protocolo já está no Arquivo' });
    }

    // Prazo do Arquivo conta a partir de hoje (quando chega pra eles), não da
    // data de entrada original do protocolo - senão já nasce vencido.
    const hoje = hojeManaus();
    const novaDataVencimento = await calcularDataVencimento(hoje, s.prazo, s.tipo_prazo);

    await pool.query(
      `UPDATE protocolos
       SET responsavel_id = $1, servico_id = $2, data_vencimento = $3,
           prazo_base_data = $6,
           situacao = $4,
           status = CASE WHEN status IN ('aguardando', 'concluido', 'concluido_parcial') THEN 'andamento' ELSE status END,
           data_conclusao = CASE WHEN status IN ('concluido', 'concluido_parcial') THEN NULL ELSE data_conclusao END,
           devolvido_por_id = NULL, devolvido_em = NULL,
           updated_at = NOW()
       WHERE id = $5`,
      [destino.id, s.id, novaDataVencimento, 'fechamento/digitalização', id, hoje]
    );

    if (p.status === 'concluido') {
      await cancelarConferenciaPendente(pool, id, req.user.id, 'protocolo transferido para o Arquivo');
    }

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at) VALUES ($1, $2, $3, $4, NOW())',
      [
        id, req.user.id, 'transferencia_arquivo',
        `Protocolo ${p.numero} transferido de ${responsavelAtual.rows[0]?.nome || 'Desconhecido'} para o setor Arquivo (${destino.nome}), serviço "fechamento/digitalização"`,
      ]
    );

    res.json({ message: 'Protocolo transferido para o Arquivo com sucesso' });
  } catch (error) {
    console.error('Erro ao transferir protocolo para o Arquivo:', error);
    res.status(500).json({ message: 'Erro ao transferir protocolo para o Arquivo' });
  }
});

// Envia um protocolo concluído para o setor de Atendimento (Orçamento ou Nota
// Devolutiva, com indicação de ONR). Não muda protocolos.status nem
// responsavel_id - cria um registro na tabela de encaminhamentos, que fica
// "pendente" até o Atendimento concluir a devolução.
router.post('/:id/enviar-atendimento', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { tipo, onr } = req.body;

    if (!['Registrador', 'Supervisor', 'Coordenador'].includes(req.user.cargo)) {
      return res.status(403).json({ message: 'Você não pode enviar protocolos para o Atendimento' });
    }

    const tiposValidos = ['orcamento', 'nota_devolutiva'];
    if (!tiposValidos.includes(tipo)) {
      return res.status(400).json({ message: 'Selecione o tipo de envio: Orçamento ou Nota Devolutiva.' });
    }

    const protocolo = await pool.query('SELECT id, numero, responsavel_id, status FROM protocolos WHERE id = $1', [id]);
    if (!protocolo.rows.length) {
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }
    const p = protocolo.rows[0];

    if (req.user.cargo === 'Registrador' && p.responsavel_id != req.user.id) {
      return res.status(403).json({ message: 'Você só pode enviar seus próprios protocolos para o Atendimento' });
    }
    // Regra explícita: só protocolos CONCLUÍDOS (não aceita concluído parcial,
    // em andamento, aguardando ou cancelado).
    if (p.status !== 'concluido') {
      return res.status(400).json({ message: 'Somente protocolos concluídos podem ser enviados para o Atendimento.' });
    }

    const remetente = await pool.query('SELECT nome, setor FROM usuarios WHERE id = $1', [req.user.id]);
    const nomeRemetente = remetente.rows[0]?.nome || req.user.nome || req.user.email;
    const setorOrigem = remetente.rows[0]?.setor || null;
    const onrBool = !!onr;

    const encaminhamento = await pool.query(
      `INSERT INTO protocolo_encaminhamentos_atendimento
        (protocolo_id, tipo, onr, enviado_por_id, setor_origem, enviado_em, status)
       VALUES ($1, $2, $3, $4, $5, NOW(), 'pendente')
       RETURNING *`,
      [id, tipo, onrBool, req.user.id, setorOrigem]
    );

    const tipoLabel = tipo === 'orcamento' ? 'Orçamento' : 'Nota Devolutiva';
    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at) VALUES ($1, $2, $3, $4, NOW())',
      [
        id, req.user.id, 'ENVIO_ATENDIMENTO',
        `Protocolo ${p.numero} enviado para o Atendimento por ${nomeRemetente} - Tipo: ${tipoLabel}${onrBool ? ' - Protocolo ONR' : ''}`,
      ]
    );

    res.status(201).json(encaminhamento.rows[0]);
  } catch (error) {
    console.error('Erro ao enviar protocolo para o Atendimento:', error);
    res.status(500).json({ message: 'Erro ao enviar protocolo para o Atendimento' });
  }
});

// Envia um protocolo para a Fila de Conferência. Se estiver em andamento, ele é
// CONCLUÍDO aqui (registra CONCLUSAO do usuário = conta produtividade); se já
// estiver concluído, só entra na fila (sem nova CONCLUSAO). A tabela
// protocolo_conferencias guarda o estado da fila - protocolos.status continua só
// com os 5 valores fixos. O limite de 24h úteis para alguém puxar vem de
// services/prazo-service.js (calcularLimiteConferencia). Quem executou
// (responsavel_id atual) não pode puxar a conferência.
router.post('/:id/enviar-conferencia', authMiddleware, async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;

    if (!['Registrador', 'Supervisor', 'Coordenador'].includes(req.user.cargo)) {
      return res.status(403).json({ message: 'Você não pode enviar protocolos para a Fila de Conferência' });
    }

    await client.query('BEGIN');

    const protocolo = await client.query(
      'SELECT id, numero, responsavel_id, status FROM protocolos WHERE id = $1 FOR UPDATE',
      [id]
    );
    if (!protocolo.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }
    const p = protocolo.rows[0];

    if (req.user.cargo === 'Registrador' && p.responsavel_id != req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ message: 'Você só pode enviar seus próprios protocolos para a conferência' });
    }
    if (!['andamento', 'concluido'].includes(p.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Somente protocolos em andamento ou concluídos podem ser enviados para a Fila de Conferência.' });
    }

    const jaPendente = await client.query(
      "SELECT id FROM protocolo_conferencias WHERE protocolo_id = $1 AND status = 'pendente'",
      [id]
    );
    if (jaPendente.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Este protocolo já está na Fila de Conferência' });
    }

    const remetente = await client.query('SELECT nome FROM usuarios WHERE id = $1', [req.user.id]);
    const nomeRemetente = remetente.rows[0]?.nome || req.user.nome || req.user.email;

    if (p.status === 'andamento') {
      // hojeManaus(), não CURRENT_DATE (data do servidor de banco, que pode ser UTC).
      await client.query(
        "UPDATE protocolos SET status = 'concluido', data_conclusao = $1, updated_at = NOW() WHERE id = $2",
        [hojeManaus(), id]
      );
      await client.query(
        `INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at)
         VALUES ($1, $2, 'CONCLUSAO', $3, NOW())`,
        [id, req.user.id, `Protocolo concluído por ${nomeRemetente} e enviado para a Fila de Conferência`]
      );
    }

    // Mesmo instante para enviado_em e para o cálculo do limite.
    const agora = new Date();
    const limite = await calcularLimiteConferenciaDB(agora, client);
    const conferencia = await client.query(
      `INSERT INTO protocolo_conferencias
         (protocolo_id, executado_por_id, enviado_por_id, enviado_em, prazo_limite, status)
       VALUES ($1, $2, $3, $4, $5, 'pendente')
       RETURNING *`,
      [id, p.responsavel_id, req.user.id, agora, limite]
    );

    await client.query(
      `INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at)
       VALUES ($1, $2, 'ENVIO_CONFERENCIA', $3, NOW())`,
      [
        id, req.user.id,
        `Protocolo ${p.numero} enviado para a Fila de Conferência por ${nomeRemetente} - limite para ser puxado: ${formatarDataHoraManaus(limite)}`,
      ]
    );

    await client.query('COMMIT');
    res.status(201).json(conferencia.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') {
      return res.status(409).json({ message: 'Este protocolo já está na Fila de Conferência' });
    }
    console.error('Erro ao enviar protocolo para a Fila de Conferência:', error);
    res.status(500).json({ message: 'Erro ao enviar protocolo para a Fila de Conferência' });
  } finally {
    client.release();
  }
});

// Reabrir protocolo concluído
router.post('/:id/reabrir', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { novo_responsavel_id, novo_servico_id, entrar_fila } = req.body;

    if (!novo_servico_id) {
      return res.status(400).json({ message: 'Selecione o novo serviço para reabrir o protocolo.' });
    }

    const protocolo = await pool.query(
      'SELECT id, numero, responsavel_id, status FROM protocolos WHERE id = $1',
      [id]
    );
    if (!protocolo.rows.length) {
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }
    const p = protocolo.rows[0];
    if (p.status.toLowerCase() !== 'concluido') {
      return res.status(400).json({ message: 'Protocolo não está concluído' });
    }

    // Reabertura pelo Balcão de Atendimento: volta para a fila (setor de atendimento)
    // em vez de ser atribuído diretamente a um registrador.
    const novoStatus = entrar_fila ? 'aguardando' : 'andamento';
    const idResponsavelFinal = entrar_fila ? req.user.id : novo_responsavel_id;

    const responsavelAnterior = await pool.query('SELECT nome FROM usuarios WHERE id = $1', [p.responsavel_id]);
    const novoResp = await pool.query('SELECT nome FROM usuarios WHERE id = $1 AND ativo = true', [idResponsavelFinal]);
    if (!novoResp.rows.length) {
      return res.status(404).json({ message: 'Responsável não encontrado' });
    }

    const servico = await pool.query('SELECT id, nome, prazo, tipo_prazo FROM servicos WHERE id = $1', [novo_servico_id]);
    if (!servico.rows.length) {
      return res.status(404).json({ message: 'Serviço não encontrado' });
    }
    const s = servico.rows[0];

    const hoje = hojeManaus();
    const novaDataVencimento = await calcularDataVencimento(hoje, s.prazo, s.tipo_prazo);

    await pool.query(
      `UPDATE protocolos
       SET status = $1,
           responsavel_id = $2,
           servico_id = $3,
           data_entrada = $4,
           prazo_base_data = $4,
           data_vencimento = $5,
           data_conclusao = NULL,
           updated_at = NOW()
       WHERE id = $6`,
      [novoStatus, idResponsavelFinal, novo_servico_id, hoje, novaDataVencimento, id]
    );

    const nomeAnterior = responsavelAnterior.rows[0]?.nome || 'Desconhecido';
    const nomeNovo = novoResp.rows[0]?.nome || 'Desconhecido';
    const descricao = entrar_fila
      ? `Protocolo reaberto por ${nomeNovo} e reenviado à fila de atendimento com serviço "${s.nome}". Conclusão anterior por ${nomeAnterior} mantida no histórico.`
      : `Protocolo reaberto por ${nomeNovo} com serviço "${s.nome}". Novo vencimento: ${novaDataVencimento}. Conclusão anterior por ${nomeAnterior} mantida no histórico.`;
    await pool.query(
      `INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at)
       VALUES ($1, $2, 'reabertura', $3, NOW())`,
      [id, req.user.id, descricao]
    );

    await cancelarConferenciaPendente(pool, id, req.user.id, 'protocolo reaberto');

    res.json({ message: 'Protocolo reaberto com sucesso' });
  } catch (error) {
    console.error('Erro ao reabrir protocolo:', error);
    res.status(500).json({ message: 'Erro ao reabrir protocolo' });
  }
});

// Verificar se protocolo já existe por número
router.get('/verificar/:numero', authMiddleware, async (req, res) => {
  try {
    const { numero } = req.params;
    if (!numero || numero.length < 2) return res.json({ existe: false });

    const result = await pool.query(
      `SELECT p.id, p.numero, p.status, p.responsavel_id,
              u.nome as responsavel_nome, s.nome as servico_nome
       FROM protocolos p
       JOIN usuarios u ON p.responsavel_id = u.id
       JOIN servicos s ON p.servico_id = s.id
       WHERE p.numero = $1
       LIMIT 1`,
      [numero]
    );

    if (!result.rows.length) return res.json({ existe: false });

    const p = result.rows[0];
    const statusLower = (p.status || '').toLowerCase();
    const code = statusLower === 'concluido' ? 'PROTOCOLO_CONCLUIDO' :
                 statusLower === 'aguardando' ? 'PROTOCOLO_AGUARDANDO' :
                 'PROTOCOLO_EM_ANDAMENTO';

    return res.json({
      existe: true,
      id: p.id,
      status: p.status,
      responsavel_nome: p.responsavel_nome,
      servico_nome: p.servico_nome,
      code,
    });
  } catch (error) {
    console.error('Erro ao verificar protocolo:', error);
    res.status(500).json({ message: 'Erro ao verificar' });
  }
});

// ============================================================
// SESSÕES DE TRABALHO
// ============================================================

// Iniciar sessão de trabalho em um protocolo
router.post('/:id/iniciar', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    const protocolo = await pool.query(
      'SELECT id, status, responsavel_id FROM protocolos WHERE id = $1',
      [id]
    );
    if (protocolo.rows.length === 0) {
      return res.status(404).json({ message: 'Protocolo não encontrado' });
    }
    if (protocolo.rows[0].status !== 'andamento') {
      return res.status(400).json({ message: 'Só é possível iniciar sessão em protocolos em andamento' });
    }

    const sessaoExistente = await pool.query(
      'SELECT id FROM protocolo_sessoes WHERE protocolo_id = $1 AND usuario_id = $2 AND pausado_em IS NULL',
      [id, req.user.id]
    );
    if (sessaoExistente.rows.length > 0) {
      return res.status(400).json({ message: 'Você já possui uma sessão ativa neste protocolo' });
    }

    const result = await pool.query(
      'INSERT INTO protocolo_sessoes (protocolo_id, usuario_id) VALUES ($1, $2) RETURNING *',
      [id, req.user.id]
    );

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
      [id, req.user.id, 'INICIO_SESSAO', `Sessão de trabalho iniciada por ${req.user.email}`]
    );

    res.json(result.rows[0]);
  } catch (error) {
    console.error('Erro ao iniciar sessão:', error);
    res.status(500).json({ message: 'Erro ao iniciar sessão' });
  }
});

// Pausar sessão de trabalho (nota obrigatória)
router.post('/:id/pausar', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { nota } = req.body;

    if (!nota || !nota.trim()) {
      return res.status(400).json({ message: 'A nota é obrigatória ao pausar. Descreva o que foi feito e o que está pendente.' });
    }

    const sessao = await pool.query(
      'SELECT id FROM protocolo_sessoes WHERE protocolo_id = $1 AND usuario_id = $2 AND pausado_em IS NULL',
      [id, req.user.id]
    );
    if (sessao.rows.length === 0) {
      return res.status(404).json({ message: 'Nenhuma sessão ativa encontrada para este protocolo' });
    }

    await pool.query(
      'UPDATE protocolo_sessoes SET pausado_em = NOW(), nota_pausa = $1 WHERE id = $2',
      [nota.trim(), sessao.rows[0].id]
    );

    await pool.query(
      'INSERT INTO protocolo_notas (protocolo_id, usuario_id, nota) VALUES ($1, $2, $3)',
      [id, req.user.id, `[Pausa] ${nota.trim()}`]
    );

    await pool.query(
      'INSERT INTO historico (protocolo_id, usuario_id, acao, descricao) VALUES ($1, $2, $3, $4)',
      [id, req.user.id, 'PAUSA_SESSAO', `Sessão pausada por ${req.user.email}`]
    );

    res.json({ message: 'Sessão pausada com sucesso' });
  } catch (error) {
    console.error('Erro ao pausar sessão:', error);
    res.status(500).json({ message: 'Erro ao pausar sessão' });
  }
});

module.exports = router;
