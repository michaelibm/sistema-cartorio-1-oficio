// Núcleo da transferência/puxada de protocolo (usado por POST /:id/transferir e
// pela Fila de Conferência). Roda DENTRO de uma transação já aberta pelo chamador
// (BEGIN/COMMIT/ROLLBACK ficam com quem chama). Erros de validação são lançados
// como exceção com .status (HTTP) e .message.
//
// Prazo: quando a transferência inicia uma nova execução de serviço (protocolo
// sai de aguardando/concluído para andamento, ou o serviço executado muda), o
// prazo passa a contar de HOJE (America/Manaus) - ver services/prazo-service.js.
// Trocar só o responsável de um protocolo que já está em andamento no mesmo
// serviço NÃO renova o prazo, e repetir a requisição também não (a segunda
// chamada já encontra o protocolo em andamento).

const {
  hojeManaus,
  calcularDataVencimento,
  iniciaNovaExecucao,
  formatarDataBR,
} = require('./prazo-service');
const { cancelarConferenciaPendente } = require('./conferencia-service');

function erroHttp(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

async function transferirProtocolo(client, { protocoloId, novoResponsavelId, servicoId, usuarioId }) {
  const id = protocoloId;
  const novo_responsavel_id = novoResponsavelId;
  const servico_id = servicoId;

  // FOR UPDATE: duas requisições simultâneas (duplo clique, dois registradores
  // puxando o mesmo protocolo) são serializadas; a segunda já vê "andamento".
  const protocolo = await client.query(
    'SELECT id, numero, responsavel_id, status, servico_id, data_entrada FROM protocolos WHERE id = $1 FOR UPDATE',
    [id]
  );
  if (!protocolo.rows.length) {
    throw erroHttp(404, 'Protocolo não encontrado');
  }
  const p = protocolo.rows[0];
  const statusAtual = p.status;
  const statusPermitidos = ['andamento', 'aguardando', 'concluido', 'concluido_parcial'];
  if (!statusPermitidos.includes(statusAtual)) {
    throw erroHttp(400, 'Só é possível transferir protocolos em andamento, aguardando ou concluídos');
  }
  const reabrindo = statusAtual === 'concluido' || statusAtual === 'concluido_parcial';

  const responsavelAtual = await client.query('SELECT nome FROM usuarios WHERE id = $1', [p.responsavel_id]);
  const novoResponsavel = await client.query('SELECT nome, setor FROM usuarios WHERE id = $1 AND ativo = true', [novo_responsavel_id]);

  if (!novoResponsavel.rows.length) {
    throw erroHttp(404, 'Novo responsável não encontrado');
  }

  // Ao puxar da fila, o registrador pode definir o serviço real que irá executar
  // (o serviço escolhido pelo atendimento costuma ser só uma categoria de triagem).
  const servicoInformado = servico_id ? Number(servico_id) : null;

  // Toda transferência permitida deixa o protocolo em "andamento" (ver CASE no UPDATE).
  const novaExecucao = iniciaNovaExecucao({
    statusAtual,
    statusNovo: 'andamento',
    servicoAtualId: p.servico_id,
    servicoNovoId: servicoInformado,
  });

  let servicoNome = null;
  let nomeServicoPrazo = null;
  let dataBase = null;
  let novaDataVencimento = null;

  const sets = ['responsavel_id = $1'];
  const params = [novo_responsavel_id];

  if (servicoInformado) {
    const servicoResult = await client.query('SELECT id, nome, prazo, tipo_prazo FROM servicos WHERE id = $1', [servicoInformado]);
    if (!servicoResult.rows.length) {
      throw erroHttp(404, 'Serviço não encontrado');
    }
    servicoNome = servicoResult.rows[0].nome;
    sets.push(`servico_id = $${params.push(servicoInformado)}`);
    if (novaExecucao) {
      const s = servicoResult.rows[0];
      nomeServicoPrazo = s.nome;
      dataBase = hojeManaus();
      novaDataVencimento = await calcularDataVencimento(dataBase, s.prazo, s.tipo_prazo, client);
    }
  } else if (novaExecucao) {
    // Puxada sem escolher serviço: o prazo é o do serviço que o protocolo já tem.
    const servicoResult = await client.query('SELECT nome, prazo, tipo_prazo FROM servicos WHERE id = $1', [p.servico_id]);
    const s = servicoResult.rows[0];
    nomeServicoPrazo = s.nome;
    dataBase = hojeManaus();
    novaDataVencimento = await calcularDataVencimento(dataBase, s.prazo, s.tipo_prazo, client);
  }

  if (novaExecucao) {
    sets.push(`data_vencimento = $${params.push(novaDataVencimento)}`);
    sets.push(`prazo_base_data = $${params.push(dataBase)}`);
  }

  await client.query(
    `UPDATE protocolos
     SET ${sets.join(', ')},
         status = CASE WHEN status IN ('aguardando', 'concluido', 'concluido_parcial') THEN 'andamento' ELSE status END,
         data_conclusao = CASE WHEN status IN ('concluido', 'concluido_parcial') THEN NULL ELSE data_conclusao END,
         devolvido_por_id = NULL, devolvido_em = NULL, situacao = NULL,
         updated_at = NOW()
     WHERE id = $${params.length + 1}`,
    [...params, id]
  );

  const nomeAtual = responsavelAtual.rows[0]?.nome || 'Desconhecido';
  const nomeNovo = novoResponsavel.rows[0]?.nome || 'Desconhecido';
  const prefixo = reabrindo ? 'Protocolo reaberto e transferido' : 'Protocolo transferido';
  // Atenção: o trecho 'serviço definido como "..."' é lido por
  // scripts/recalcular-prazos-puxada.js para reconstruir a data da puxada.
  let descricao = servicoNome
    ? `${prefixo} de ${nomeAtual} para ${nomeNovo}, serviço definido como "${servicoNome}"`
    : `${prefixo} de ${nomeAtual} para ${nomeNovo}`;
  if (novaExecucao) {
    descricao += novaDataVencimento
      ? ` - prazo do serviço "${nomeServicoPrazo}" iniciado em ${formatarDataBR(dataBase)}, vencimento ${formatarDataBR(novaDataVencimento)}`
      : ` - serviço "${nomeServicoPrazo}" sem prazo definido (iniciado em ${formatarDataBR(dataBase)})`;
  }
  await client.query(
    `INSERT INTO historico (protocolo_id, usuario_id, acao, descricao, created_at)
     VALUES ($1, $2, 'transferencia', $3, NOW())`,
    [id, usuarioId, descricao]
  );

  // Saiu de 'concluido': a conferência pendente (se houver) perde o sentido.
  // (A puxada da Fila de Conferência marca a conferência como 'puxado' ANTES de
  // chamar esta função, então ela não é cancelada por aqui.)
  if (statusAtual === 'concluido') {
    await cancelarConferenciaPendente(client, id, usuarioId, 'protocolo transferido/reaberto fora da Fila de Conferência');
  }

  return {
    novo_prazo: novaExecucao,
    prazo_base_data: dataBase,
    data_vencimento: novaDataVencimento,
  };
}

module.exports = { transferirProtocolo };
