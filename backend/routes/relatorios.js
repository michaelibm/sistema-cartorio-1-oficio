const fetch = (...args) => import('node-fetch').then(({default: fetch}) => fetch(...args));
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { hojeManaus } = require('../services/prazo-service');

// "Hoje", início do mês e início da semana (domingo) no dia civil de Manaus.
// (new Date().toISOString() é o dia UTC, que vira às 20h de Manaus.)
const inicioMesManaus = () => `${hojeManaus().slice(0, 8)}01`;
function inicioSemanaManaus() {
  const [a, m, d] = hojeManaus().split('-').map(Number);
  const dia = new Date(Date.UTC(a, m - 1, d));
  dia.setUTCDate(dia.getUTCDate() - dia.getUTCDay());
  return dia.toISOString().slice(0, 10);
}

// Função auxiliar para construir filtro de data
function buildDateFilter(dataInicio, dataFim) {
  let dateFilter = '';
  const params = [];
  
  if (dataInicio && dataFim) {
    dateFilter = 'AND p.data_entrada BETWEEN $1 AND $2';
    params.push(dataInicio, dataFim);
  } else if (dataInicio) {
    dateFilter = 'AND p.data_entrada >= $1';
    params.push(dataInicio);
  } else if (dataFim) {
    dateFilter = 'AND p.data_entrada <= $1';
    params.push(dataFim);
  }
  
  return { dateFilter, params };
}

// Relatório geral
router.get('/geral', authMiddleware, async (req, res) => {
  try {
    const { data_inicio, data_fim } = req.query;
    const { dateFilter, params } = buildDateFilter(data_inicio, data_fim);

    const stats = await pool.query(`
      SELECT 
        COUNT(*)::int as total_protocolos,
        COUNT(*) FILTER (WHERE status = 'andamento')::int as em_andamento,
        COUNT(*) FILTER (WHERE status = 'concluido')::int as concluidos,
        COUNT(*) FILTER (WHERE status = 'concluido' AND data_conclusao <= data_vencimento)::int as concluidos_no_prazo,
        COUNT(*) FILTER (WHERE status = 'concluido' AND data_conclusao > data_vencimento)::int as concluidos_atrasados,
        COUNT(*) FILTER (WHERE status = 'andamento' AND data_vencimento < CURRENT_DATE)::int as atrasados_ativos,
        COALESCE(ROUND(AVG(data_conclusao - data_entrada)), 0)::int as tempo_medio_conclusao
      FROM protocolos p
      WHERE 1=1 ${dateFilter}
    `, params);

    res.json(stats.rows[0]);
  } catch (error) {
    console.error('Erro ao gerar relatório geral:', error);
    res.status(500).json({ message: 'Erro ao gerar relatório' });
  }
});

// Relatório por funcionário
router.get('/por-funcionario', authMiddleware, async (req, res) => {
  try {
    const { data_inicio, data_fim } = req.query;
    const { dateFilter, params } = buildDateFilter(data_inicio, data_fim);

    const result = await pool.query(`
      SELECT
        u.id,
        u.nome,
        u.cargo,
        COUNT(p.id)::int as total_protocolos,
        COUNT(p.id) FILTER (WHERE p.status = 'andamento')::int as em_andamento,
        -- Concluídos: conta pelo historico para preservar produtividade mesmo se protocolo for reaberto
        COALESCE((
          SELECT COUNT(*)::int FROM historico h
          WHERE h.usuario_id = u.id AND h.acao = 'CONCLUSAO'
          ${dateFilter ? dateFilter.replace('AND p.data_entrada', 'AND h.created_at') : ''}
        ), 0) as concluidos,
        COUNT(p.id) FILTER (WHERE p.status = 'concluido' AND p.data_conclusao <= p.data_vencimento)::int as no_prazo,
        COUNT(p.id) FILTER (WHERE p.status = 'concluido' AND p.data_conclusao > p.data_vencimento)::int as atrasados,
        CASE
          WHEN COALESCE((
            SELECT COUNT(*)::int FROM historico h2
            WHERE h2.usuario_id = u.id AND h2.acao = 'CONCLUSAO'
            ${dateFilter ? dateFilter.replace('AND p.data_entrada', 'AND h2.created_at') : ''}
          ), 0) > 0 THEN
            ROUND(
              (COUNT(p.id) FILTER (WHERE p.status = 'concluido' AND p.data_conclusao <= p.data_vencimento)::numeric /
               GREATEST(COALESCE((
                 SELECT COUNT(*)::int FROM historico h3
                 WHERE h3.usuario_id = u.id AND h3.acao = 'CONCLUSAO'
                 ${dateFilter ? dateFilter.replace('AND p.data_entrada', 'AND h3.created_at') : ''}
               ), 0), 1)::numeric) * 100
            )::int
          ELSE 0
        END as taxa_sucesso
      FROM usuarios u
      LEFT JOIN protocolos p ON u.id = p.responsavel_id ${dateFilter.replace('AND', 'AND')}
      WHERE u.ativo = true
      GROUP BY u.id, u.nome, u.cargo
      ORDER BY total_protocolos DESC, u.nome
    `, params);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao gerar relatório por funcionário:', error);
    res.status(500).json({ message: 'Erro ao gerar relatório' });
  }
});

// Relatório por tipo de serviço
router.get('/por-servico', authMiddleware, async (req, res) => {
  try {
    const { data_inicio, data_fim } = req.query;
    const { dateFilter, params } = buildDateFilter(data_inicio, data_fim);

    const result = await pool.query(`
      SELECT 
        s.id,
        s.nome,
        s.prazo,
        s.tipo_prazo,
        COUNT(p.id)::int as total_protocolos,
        COUNT(p.id) FILTER (WHERE p.status = 'andamento')::int as em_andamento,
        COUNT(p.id) FILTER (WHERE p.status = 'concluido')::int as concluidos,
        COUNT(p.id) FILTER (WHERE p.status = 'concluido' AND p.data_conclusao <= p.data_vencimento)::int as no_prazo,
        COALESCE(
          ROUND(AVG(p.data_conclusao - p.data_entrada) FILTER (WHERE p.status = 'concluido')), 
          0
        )::int as tempo_medio
      FROM servicos s
      LEFT JOIN protocolos p ON s.id = p.servico_id ${dateFilter.replace('AND', 'AND')}
      WHERE s.ativo = true
      GROUP BY s.id, s.nome, s.prazo, s.tipo_prazo
      ORDER BY total_protocolos DESC, s.nome
    `, params);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao gerar relatório por serviço:', error);
    res.status(500).json({ message: 'Erro ao gerar relatório' });
  }
});

// Protocolos vencendo (próximos 7 dias)
router.get('/vencendo', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        p.*,
        s.nome as servico_nome,
        u.nome as responsavel_nome,
        (p.data_vencimento - CURRENT_DATE)::int as dias_restantes
      FROM protocolos p
      JOIN servicos s ON p.servico_id = s.id
      JOIN usuarios u ON p.responsavel_id = u.id
      WHERE p.status = 'andamento' 
        AND p.data_vencimento BETWEEN CURRENT_DATE AND CURRENT_DATE + 7
      ORDER BY p.data_vencimento ASC
    `);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar protocolos vencendo:', error);
    res.status(500).json({ message: 'Erro ao buscar protocolos' });
  }
});

// Protocolos atrasados
router.get('/atrasados', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        p.*,
        s.nome as servico_nome,
        u.nome as responsavel_nome,
        (CURRENT_DATE - p.data_vencimento)::int as dias_atraso
      FROM protocolos p
      JOIN servicos s ON p.servico_id = s.id
      JOIN usuarios u ON p.responsavel_id = u.id
      WHERE p.status = 'andamento' 
        AND p.data_vencimento < CURRENT_DATE
      ORDER BY dias_atraso DESC
    `);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar protocolos atrasados:', error);
    res.status(500).json({ message: 'Erro ao buscar protocolos' });
  }
});

// Histórico de um protocolo
router.get('/historico/:protocolo_id', authMiddleware, async (req, res) => {
  try {
    const { protocolo_id } = req.params;

    const result = await pool.query(`
      SELECT 
        h.*,
        u.nome as usuario_nome,
        u.email as usuario_email
      FROM historico h
      LEFT JOIN usuarios u ON h.usuario_id = u.id
      WHERE h.protocolo_id = $1
      ORDER BY h.created_at DESC
    `, [protocolo_id]);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar histórico:', error);
    res.status(500).json({ message: 'Erro ao buscar histórico' });
  }
});

// Produção diária (últimos 30 dias)
router.get('/producao-diaria', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        data_entrada::date as dia,
        COUNT(*)::int as criados,
        COUNT(*) FILTER (WHERE status = 'concluido')::int as concluidos
      FROM protocolos
      WHERE data_entrada >= CURRENT_DATE - 30
      GROUP BY data_entrada::date
      ORDER BY dia ASC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar produção diária:', error);
    res.status(500).json({ message: 'Erro ao buscar produção diária' });
  }
});

// Produção por funcionário detalhada
router.get('/produtividade', authMiddleware, async (req, res) => {
  try {
    const { data_inicio, data_fim } = req.query;
    
    const dataIni = data_inicio || inicioMesManaus();
    const dataFm = data_fim || hojeManaus();

    const result = await pool.query(`
      SELECT
        u.id,
        u.nome,
        u.cargo,
        u.setor,
        COUNT(p.id)::int as total_criados,
        -- Conclusões pelo historico: preserva produtividade mesmo se protocolo for reaberto
        (SELECT COUNT(*)::int FROM historico h
         WHERE h.usuario_id = u.id AND h.acao = 'CONCLUSAO'
         AND (h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date BETWEEN $1 AND $2) as total_concluidos,
        COUNT(p.id) FILTER (WHERE p.status = 'andamento')::int as em_andamento,
        COUNT(p.id) FILTER (WHERE p.status = 'concluido' AND p.data_conclusao <= p.data_vencimento)::int as no_prazo,
        COUNT(p.id) FILTER (WHERE p.status = 'concluido' AND p.data_conclusao > p.data_vencimento)::int as atrasados,
        COALESCE(ROUND(
          COUNT(p.id)::numeric / NULLIF(($2::date - $1::date + 1), 0), 2
        ), 0)::float as media_diaria,
        MIN(p.data_entrada)::text as primeiro_protocolo,
        MAX(p.data_entrada)::text as ultimo_protocolo
      FROM usuarios u
      LEFT JOIN protocolos p ON u.id = p.responsavel_id
        AND p.data_entrada BETWEEN $1 AND $2
      WHERE u.ativo = true
      GROUP BY u.id, u.nome, u.cargo, u.setor
      ORDER BY total_criados DESC
    `, [dataIni, dataFm]);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar produtividade:', error);
    res.status(500).json({ message: 'Erro ao buscar produtividade' });
  }
});

// KPIs executivos
router.get('/kpis', authMiddleware, async (req, res) => {
  try {
    const hoje = hojeManaus();
    const inicioSemana = inicioSemanaManaus();
    const inicioMes = inicioMesManaus();

    const result = await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE data_entrada = $1)::int as criados_hoje,
        COUNT(*) FILTER (WHERE data_entrada >= $2)::int as criados_semana,
        COUNT(*) FILTER (WHERE data_entrada >= $3)::int as criados_mes,
        -- Conclusões pelo historico: preserva produtividade mesmo se protocolo for reaberto
        (SELECT COUNT(*)::int FROM historico h
         WHERE h.acao = 'CONCLUSAO'
         AND (h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date = $1) as concluidos_hoje,
        (SELECT COUNT(*)::int FROM historico h
         WHERE h.acao = 'CONCLUSAO'
         AND (h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date >= $3) as concluidos_mes,
        COUNT(*) FILTER (WHERE status = 'andamento')::int as em_andamento,
        COUNT(*) FILTER (WHERE status = 'andamento' AND data_vencimento < $1)::int as atrasados,
        COUNT(DISTINCT responsavel_id)::int as funcionarios_ativos
      FROM protocolos
    `, [hoje, inicioSemana, inicioMes]);

    // Média por funcionário no mês
    const mediaResult = await pool.query(`
      SELECT COALESCE(ROUND(
        COUNT(p.id)::numeric / NULLIF(COUNT(DISTINCT p.responsavel_id), 0), 1
      ), 0)::float as media_por_funcionario
      FROM protocolos p
      WHERE p.data_entrada >= $1
    `, [inicioMes]);

    res.json({ ...result.rows[0], media_por_funcionario: mediaResult.rows[0].media_por_funcionario });
  } catch (error) {
    console.error('Erro ao buscar KPIs:', error);
    res.status(500).json({ message: 'Erro ao buscar KPIs' });
  }
});

// Tendência mensal (últimos 6 meses)
router.get('/tendencia-mensal', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(`
      WITH conclusoes_mes AS (
        SELECT
          TO_CHAR((created_at::timestamptz AT TIME ZONE 'America/Manaus'), 'YYYY-MM') as mes,
          COUNT(*)::int as total
        FROM historico
        WHERE acao = 'CONCLUSAO'
          AND created_at >= CURRENT_DATE - INTERVAL '6 months'
        GROUP BY 1
      )
      SELECT
        TO_CHAR(p.data_entrada, 'YYYY-MM') as mes,
        TO_CHAR(p.data_entrada, 'Mon/YY') as mes_label,
        COUNT(*)::int as criados,
        COALESCE(c.total, 0)::int as concluidos,
        COUNT(*) FILTER (WHERE p.status = 'andamento' AND p.data_vencimento < CURRENT_DATE)::int as atrasados
      FROM protocolos p
      LEFT JOIN conclusoes_mes c ON c.mes = TO_CHAR(p.data_entrada, 'YYYY-MM')
      WHERE p.data_entrada >= CURRENT_DATE - INTERVAL '6 months'
      GROUP BY TO_CHAR(p.data_entrada, 'YYYY-MM'), TO_CHAR(p.data_entrada, 'Mon/YY'), c.total
      ORDER BY mes ASC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar tendência mensal:', error);
    res.status(500).json({ message: 'Erro ao buscar tendência mensal' });
  }
});

// Ranking funcionários do mês
router.get('/ranking', authMiddleware, async (req, res) => {
  try {
    const inicioMes = inicioMesManaus();
    
    const result = await pool.query(`
      SELECT
        u.id,
        u.nome,
        u.cargo,
        u.setor,
        COUNT(p.id)::int as total,
        -- Conclusões pelo historico: preserva produtividade mesmo se protocolo for reaberto
        (SELECT COUNT(*)::int FROM historico h
         WHERE h.usuario_id = u.id AND h.acao = 'CONCLUSAO'
         AND (h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date >= $1) as concluidos,
        CASE
          WHEN COUNT(p.id) > 0 THEN
            ROUND((
              (SELECT COUNT(*)::int FROM historico h2
               WHERE h2.usuario_id = u.id AND h2.acao = 'CONCLUSAO'
               AND (h2.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date >= $1)::numeric
              / COUNT(p.id)) * 100)::int
          ELSE 0
        END as taxa_conclusao
      FROM usuarios u
      LEFT JOIN protocolos p ON u.id = p.responsavel_id AND p.data_entrada >= $1
      WHERE u.ativo = true AND u.cargo != 'Supervisor'
      GROUP BY u.id, u.nome, u.cargo, u.setor
      ORDER BY concluidos DESC, total DESC
      LIMIT 10
    `, [inicioMes]);

    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar ranking:', error);
    res.status(500).json({ message: 'Erro ao buscar ranking' });
  }
});

// ─── Relatório IA ─────────────────────────────────────────────────────────────
router.post('/analise-ia', authMiddleware, async (req, res) => {
  try {
    const hoje = hojeManaus();
    const inicioMes = inicioMesManaus();

    // Buscar todos os dados necessários em paralelo
    const [kpis, ranking, servicos, tendencia, atrasados] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE data_entrada = $1)::int as criados_hoje,
          COUNT(*) FILTER (WHERE data_entrada >= $2)::int as criados_mes,
          (SELECT COUNT(*)::int FROM historico h WHERE h.acao = 'CONCLUSAO'
           AND (h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date >= $2) as concluidos_mes,
          COUNT(*) FILTER (WHERE status = 'andamento')::int as em_andamento,
          COUNT(*) FILTER (WHERE status = 'andamento' AND data_vencimento < $1)::int as atrasados
        FROM protocolos
      `, [hoje, inicioMes]),

      pool.query(`
        SELECT u.nome, u.cargo, u.setor,
          COUNT(p.id)::int as total,
          (SELECT COUNT(*)::int FROM historico h
           WHERE h.usuario_id = u.id AND h.acao = 'CONCLUSAO'
           AND (h.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date BETWEEN $1 AND $2) as concluidos,
          COUNT(p.id) FILTER (WHERE p.status = 'andamento' AND p.data_vencimento < $3)::int as atrasados_ativos,
          CASE WHEN COUNT(p.id) > 0 THEN
            ROUND((
              (SELECT COUNT(*)::int FROM historico h2
               WHERE h2.usuario_id = u.id AND h2.acao = 'CONCLUSAO'
               AND (h2.created_at::timestamptz AT TIME ZONE 'America/Manaus')::date BETWEEN $1 AND $2)::numeric
              / COUNT(p.id)) * 100)::int
          ELSE 0 END as taxa_conclusao
        FROM usuarios u
        LEFT JOIN protocolos p ON u.id = p.responsavel_id AND p.data_entrada BETWEEN $1 AND $2
        WHERE u.ativo = true AND u.cargo = 'Registrador'
        GROUP BY u.id, u.nome, u.cargo, u.setor
        ORDER BY concluidos DESC
      `, [inicioMes, hoje, hoje]),

      pool.query(`
        SELECT s.nome, s.prazo, s.tipo_prazo,
          COUNT(p.id)::int as total,
          COUNT(p.id) FILTER (WHERE p.status = 'andamento')::int as em_andamento,
          COUNT(p.id) FILTER (WHERE LOWER(p.status) = 'concluido')::int as concluidos,
          COUNT(p.id) FILTER (WHERE p.status = 'andamento' AND p.data_vencimento < $1)::int as atrasados
        FROM servicos s
        LEFT JOIN protocolos p ON s.id = p.servico_id
        WHERE s.ativo = true
        GROUP BY s.id, s.nome, s.prazo, s.tipo_prazo
        ORDER BY total DESC
        LIMIT 10
      `, [hoje]),

      pool.query(`
        WITH conclusoes_mes AS (
          SELECT TO_CHAR((created_at::timestamptz AT TIME ZONE 'America/Manaus'), 'YYYY-MM') as mes_key,
            COUNT(*)::int as total_concluidos
          FROM historico WHERE acao = 'CONCLUSAO'
          AND created_at >= CURRENT_DATE - INTERVAL '4 months'
          GROUP BY 1
        )
        SELECT TO_CHAR(p.data_entrada, 'Mon/YY') as mes,
          COUNT(*)::int as criados,
          COALESCE(c.total_concluidos, 0)::int as concluidos
        FROM protocolos p
        LEFT JOIN conclusoes_mes c ON c.mes_key = TO_CHAR(p.data_entrada, 'YYYY-MM')
        WHERE p.data_entrada >= CURRENT_DATE - INTERVAL '4 months'
        GROUP BY TO_CHAR(p.data_entrada, 'YYYY-MM'), TO_CHAR(p.data_entrada, 'Mon/YY'), c.total_concluidos
        ORDER BY TO_CHAR(p.data_entrada, 'YYYY-MM') ASC
      `),

      pool.query(`
        SELECT p.numero, s.nome as servico, u.nome as responsavel,
          (CURRENT_DATE - p.data_vencimento)::int as dias_atraso
        FROM protocolos p
        JOIN servicos s ON p.servico_id = s.id
        JOIN usuarios u ON p.responsavel_id = u.id
        WHERE p.status = 'andamento' AND p.data_vencimento < $1
        ORDER BY dias_atraso DESC LIMIT 10
      `, [hoje]),
    ]);

    const k = kpis.rows[0];
    const taxaMes = k.criados_mes > 0 ? Math.round((k.concluidos_mes / k.criados_mes) * 100) : 0;

    const prompt = `Você é um analista especializado em cartórios de registro de imóveis. Analise os dados abaixo e gere um relatório gerencial em português, com linguagem profissional e objetiva.

## DADOS DO MÊS ATUAL (${new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })})

**KPIs Gerais:**
- Protocolos criados hoje: ${k.criados_hoje}
- Protocolos criados no mês: ${k.criados_mes}
- Concluídos no mês: ${k.concluidos_mes} (taxa: ${taxaMes}%)
- Em andamento: ${k.em_andamento}
- Atrasados: ${k.atrasados}

**Desempenho dos Registradores:**
${ranking.rows.map(r => `- ${r.nome}: ${r.concluidos} concluídos / ${r.total} total (${r.taxa_conclusao}%) | atrasados ativos: ${r.atrasados_ativos}`).join('\n')}

**Serviços (top 10 por volume):**
${servicos.rows.map(s => `- ${s.nome} (${s.tipo_prazo === 'sem_prazo' ? 'sem prazo definido' : `prazo: ${s.prazo} dias ${s.tipo_prazo}`}): ${s.total} total, ${s.em_andamento} em andamento, ${s.concluidos} concluídos, ${s.atrasados} atrasados`).join('\n')}

**Tendência últimos 4 meses:**
${tendencia.rows.map(t => `- ${t.mes}: ${t.criados} criados, ${t.concluidos} concluídos`).join('\n')}

**Protocolos mais atrasados:**
${atrasados.rows.map(a => `- Nº ${a.numero} | ${a.servico} | Resp: ${a.responsavel} | ${a.dias_atraso} dias de atraso`).join('\n')}

---

Gere um relatório com as seguintes seções usando markdown:

## 📊 Resumo Executivo
(parágrafo resumindo a situação geral do mês)

## 🏆 Desempenho da Equipe
(análise dos registradores: quem se destacou, quem precisa de atenção, padrões observados)

## ⚠️ Gargalos e Atrasos
(análise dos protocolos atrasados, serviços com mais problemas)

## ⚙️ Serviços que Merecem Atenção
(quais serviços têm mais atrasos ou demanda crescente)

## ✅ Pontos Positivos
(o que está funcionando bem)

## 🎯 Recomendações para a Gerência
(3 a 5 ações concretas e específicas para melhorar os resultados)

Seja direto, use dados concretos nas análises e evite frases genéricas.`;

    // Chamar API do Claude
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-opus-4-6',
        max_tokens: 2000,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!response.ok) {
      const err = await response.json();
      throw new Error(err.error?.message || 'Erro na API de IA');
    }

    const data = await response.json();
    const relatorio = data.content[0].text;

    res.json({ relatorio, gerado_em: new Date().toISOString() });
  } catch (error) {
    console.error('Erro ao gerar análise IA:', error);
    res.status(500).json({ message: error.message || 'Erro ao gerar análise' });
  }
});

module.exports = router;
