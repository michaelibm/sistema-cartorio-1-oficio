// Regras compartilhadas da Fila de Conferência (tabela protocolo_conferencias,
// migration 010). O limite de 24h úteis é calculado em services/prazo-service.js.

// Cancela a conferência PENDENTE de um protocolo (se houver), registrando no
// histórico. Deve ser chamada por toda rota que tira um protocolo de 'concluido'
// (reabrir, transferir, adicionar serviço, cancelar...), porque a fila só faz
// sentido para protocolos concluídos. `db` é o pool ou um client de transação.
// Retorna true se havia uma conferência pendente e ela foi cancelada.
async function cancelarConferenciaPendente(db, protocoloId, usuarioId, motivo) {
  const r = await db.query(
    `UPDATE protocolo_conferencias
        SET status = 'cancelado', cancelado_por_id = $2, cancelado_em = NOW(), updated_at = NOW()
      WHERE protocolo_id = $1 AND status = 'pendente'
      RETURNING id`,
    [protocoloId, usuarioId]
  );
  if (!r.rowCount) return false;
  await db.query(
    `INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at)
     VALUES ($1, $2, 'CONFERENCIA_CANCELADA', $3, NOW())`,
    [protocoloId, usuarioId, `Conferência cancelada: ${motivo}`]
  );
  return true;
}

module.exports = { cancelarConferenciaPendente };
