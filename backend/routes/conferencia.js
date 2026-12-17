// Fila de Conferência: protocolos concluídos e enviados para conferência (ver
// POST /api/protocolos/:id/enviar-conferencia) que ficam disponíveis para OUTRO
// registrador puxar (ou para Supervisor/Coordenador distribuir). O estado da fila
// vive em protocolo_conferencias (migration 010), NÃO em protocolos.status.
// Passado o prazo_limite (24h úteis) só há destaque visual: o protocolo continua na fila.
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { formatarDataHoraManaus } = require('../services/prazo-service');
const { transferirProtocolo } = require('../services/transferencia-service');

const CARGOS_FILA = ['Registrador', 'Supervisor', 'Coordenador'];

function erroHttp(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Lista as conferências pendentes (atrasadas primeiro, depois prioridade e antiguidade).
router.get('/', authMiddleware, async (req, res) => {
  try {
    if (!CARGOS_FILA.includes(req.user.cargo)) {
      return res.status(403).json({ message: 'Você não tem acesso à Fila de Conferência' });
    }

    // prioridade: no 1RI é numérica; no init.sql é texto ('normal'); em bancos
    // antigos a coluna pode nem existir (lacuna de schema conhecida). Lida via
    // to_jsonb(p) para não quebrar em nenhum caso; extrai só os dígitos
    // (sem dígitos ou sem coluna = 2 = normal).
    const result = await pool.query(
      `SELECT c.id AS conferencia_id, p.id AS protocolo_id, p.numero,
              s.nome AS servico_nome,
              NULLIF(regexp_replace(COALESCE(to_jsonb(p)->>'prioridade', ''), '[^0-9]', '', 'g'), '')::int AS prioridade,
              p.observacoes,
              c.executado_por_id, ue.nome AS executado_por_nome,
              uv.nome AS enviado_por_nome,
              c.enviado_em, c.prazo_limite,
              (NOW() > c.prazo_limite) AS atrasado,
              ($1::text <> 'Registrador' OR c.executado_por_id IS DISTINCT FROM $2::int) AS pode_puxar
         FROM protocolo_conferencias c
         JOIN protocolos p ON p.id = c.protocolo_id
         JOIN servicos s ON s.id = p.servico_id
         LEFT JOIN usuarios ue ON ue.id = c.executado_por_id
         LEFT JOIN usuarios uv ON uv.id = c.enviado_por_id
        WHERE c.status = 'pendente' AND p.status = 'concluido'
        ORDER BY (NOW() > c.prazo_limite) DESC,
                 COALESCE(NULLIF(regexp_replace(COALESCE(to_jsonb(p)->>'prioridade', ''), '[^0-9]', '', 'g'), '')::int, 2) DESC,
                 c.enviado_em ASC`,
      [req.user.cargo, req.user.id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao listar Fila de Conferência:', error);
    res.status(500).json({ message: 'Erro ao listar Fila de Conferência' });
  }
});

// Puxa (Registrador) ou distribui (Supervisor/Coordenador) um protocolo da fila.
// O protocolo volta para "andamento" com o registrador conferente e o serviço
// escolhido; o prazo do serviço começa pela regra atual (transferirProtocolo).
router.post('/:id/puxar', authMiddleware, async (req, res) => {
  const client = await pool.connect();
  try {
    const conferenciaId = Number(req.params.id);
    const { servico_id, novo_responsavel_id } = req.body || {};

    if (!CARGOS_FILA.includes(req.user.cargo)) {
      return res.status(403).json({ message: 'Você não pode puxar protocolos da Fila de Conferência' });
    }
    if (!Number.isInteger(conferenciaId)) {
      return res.status(400).json({ message: 'Conferência inválida' });
    }
    if (!servico_id) {
      return res.status(400).json({ message: 'Selecione o serviço que será realizado' });
    }

    const ehRegistrador = req.user.cargo === 'Registrador';
    let destinoId;
    if (ehRegistrador) {
      if (novo_responsavel_id && Number(novo_responsavel_id) !== Number(req.user.id)) {
        return res.status(403).json({ message: 'Registradores só podem puxar para si mesmos' });
      }
      destinoId = req.user.id;
    } else {
      if (!novo_responsavel_id) {
        return res.status(400).json({ message: 'Selecione o registrador que fará a conferência' });
      }
      destinoId = Number(novo_responsavel_id);
    }

    await client.query('BEGIN');

    // Trava primeiro o protocolo e depois a conferência (mesma ordem de /transferir,
    // que trava o protocolo e depois pode cancelar a conferência): evita deadlock.
    const ref = await client.query('SELECT protocolo_id FROM protocolo_conferencias WHERE id = $1', [conferenciaId]);
    if (!ref.rows.length) throw erroHttp(404, 'Conferência não encontrada');
    const protocoloId = ref.rows[0].protocolo_id;

    const prot = await client.query('SELECT id, numero, status FROM protocolos WHERE id = $1 FOR UPDATE', [protocoloId]);
    const conf = await client.query('SELECT * FROM protocolo_conferencias WHERE id = $1 FOR UPDATE', [conferenciaId]);
    const c = conf.rows[0];
    const p = prot.rows[0];

    if (c.status !== 'pendente') {
      let msg = 'Este protocolo não está mais na Fila de Conferência';
      if (c.status === 'puxado') {
        const quem = await client.query('SELECT nome FROM usuarios WHERE id = $1', [c.puxado_por_id]);
        msg = `Este protocolo já foi puxado${quem.rows[0] ? ` por ${quem.rows[0].nome}` : ''}`;
      }
      throw erroHttp(409, msg);
    }

    if (p.status !== 'concluido') {
      // Defensivo: a conferência ficou órfã (protocolo saiu de 'concluido' sem
      // passar pelos pontos que cancelam). Cancela e persiste antes de responder.
      await client.query(
        `UPDATE protocolo_conferencias
            SET status = 'cancelado', cancelado_por_id = $2, cancelado_em = NOW(), updated_at = NOW()
          WHERE id = $1`,
        [conferenciaId, req.user.id]
      );
      await client.query(
        `INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at)
         VALUES ($1, $2, 'CONFERENCIA_CANCELADA', $3, NOW())`,
        [protocoloId, req.user.id, 'Conferência cancelada: o protocolo não estava mais concluído']
      );
      await client.query('COMMIT');
      return res.status(409).json({ message: 'Este protocolo não está mais concluído; a conferência foi cancelada' });
    }

    const destino = await client.query(
      "SELECT id, nome, cargo FROM usuarios WHERE id = $1 AND ativo = true",
      [destinoId]
    );
    if (!destino.rows.length) throw erroHttp(404, 'Registrador não encontrado');
    if (destino.rows[0].cargo !== 'Registrador') {
      throw erroHttp(400, 'A conferência só pode ser atribuída a um Registrador');
    }
    if (c.executado_por_id != null && Number(c.executado_por_id) === Number(destinoId)) {
      throw erroHttp(403, 'A conferência deve ser feita por outro registrador');
    }

    const servico = await client.query('SELECT id, nome FROM servicos WHERE id = $1 AND ativo = true', [servico_id]);
    if (!servico.rows.length) throw erroHttp(404, 'Serviço não encontrado ou inativo');

    // Marca 'puxado' ANTES de transferir: assim o cancelamento automático do núcleo
    // da transferência (que cancela conferência pendente) não pega esta conferência.
    await client.query(
      `UPDATE protocolo_conferencias
          SET status = 'puxado', puxado_por_id = $2, distribuido_por_id = $3,
              puxado_em = NOW(), updated_at = NOW()
        WHERE id = $1`,
      [conferenciaId, destinoId, ehRegistrador ? null : req.user.id]
    );

    const resultado = await transferirProtocolo(client, {
      protocoloId,
      novoResponsavelId: destinoId,
      servicoId: servico_id,
      usuarioId: req.user.id,
    });

    const limite = new Date(c.prazo_limite);
    const atrasoMs = Date.now() - limite.getTime();
    const situacaoPrazo = atrasoMs > 0
      ? `com atraso de ${Math.floor(atrasoMs / 3600000)}h`
      : 'dentro do prazo';
    let quem = destino.rows[0].nome;
    if (!ehRegistrador) {
      const dist = await client.query('SELECT nome FROM usuarios WHERE id = $1', [req.user.id]);
      quem += ` (distribuído por ${dist.rows[0]?.nome || req.user.email})`;
    }
    await client.query(
      `INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at)
       VALUES ($1, $2, 'PUXADA_CONFERENCIA', $3, NOW())`,
      [
        protocoloId, req.user.id,
        `Puxado da Fila de Conferência por ${quem} (enviado em ${formatarDataHoraManaus(c.enviado_em)}, limite ${formatarDataHoraManaus(c.prazo_limite)}, ${situacaoPrazo})`,
      ]
    );

    await client.query('COMMIT');
    res.json({
      message: 'Protocolo puxado da Fila de Conferência com sucesso',
      conferencia_id: conferenciaId,
      protocolo_id: protocoloId,
      ...resultado,
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Erro ao puxar da Fila de Conferência:', error);
    res.status(500).json({ message: 'Erro ao puxar da Fila de Conferência' });
  } finally {
    client.release();
  }
});

module.exports = router;
