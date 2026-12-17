# Deploy - Fila de Conferência

Guia para atualizar um servidor de produção com a feature "Fila de Conferência".
Execute os passos na ordem, no servidor, dentro da pasta do projeto (onde está o
`docker-compose.yml`).

> Este arquivo é atualizado a cada mudança nesta feature - não crie um `.md` novo
> para cada ajuste, edite este.

## O que a feature faz

1. O registrador (ou Supervisor/Coordenador) clica em 🔎 "Enviar para Conferência" em
   Protocolos. Se o protocolo estava **em andamento**, ele é **concluído** (uma linha
   `CONCLUSAO` no histórico = conta a produtividade de quem enviou) e entra na **Fila de
   Conferência** (menu lateral 🔎). Se já estava concluído, só entra na fila (sem nova conclusão).
2. Na fila o protocolo tem **24 horas úteis** para ser puxado: o limite é o **mesmo horário
   (relógio de Manaus)** do **primeiro dia útil seguinte** ao envio (pula sábado, domingo e a
   tabela `feriados`). Ex.: sexta 15h -> segunda 15h. Regra em `backend/services/prazo-service.js`
   (`calcularLimiteConferencia`).
3. Passado o limite só há **destaque visual** (card vermelho "Atrasado há Xh", no topo, badge
   vermelho no menu e no Dashboard). O protocolo continua na fila. Sem alertas n8n.
4. Quem puxa: qualquer **Registrador, exceto quem executou** o protocolo. Supervisor/Coordenador
   **distribuem** para um Registrador (que também não pode ser quem executou).
5. Ao puxar/distribuir, escolhe-se o **serviço**; o protocolo volta para `andamento` com o
   conferente como responsável e o prazo do serviço começa pela regra atual (dia útil seguinte).
   Depois, o conferente conclui pelo fluxo normal (gera uma `CONCLUSAO` para ele também - esperado).
6. Se o protocolo sair de `concluido` por outro caminho (reabrir, transferir, adicionar serviço,
   transferir para o Arquivo, cancelar, editar o status), a conferência pendente é **cancelada**
   automaticamente (histórico `CONFERENCIA_CANCELADA`).

`protocolos.status` **não muda de significado**: o estado da fila fica na tabela própria
`protocolo_conferencias` (`pendente` / `puxado` / `cancelado`).

## Changelog desta feature

| Commit | O que mudou | Precisa de migration? |
|---|---|---|
| `18c0773` | Fila de Conferência completa (envio, fila, puxar/distribuir, 24h úteis, Dashboard, menu) + `minha-produtividade` passa a ler a conclusão do histórico. No mesmo commit: correção do fuso das conclusões (sem migration; ver [ATUALIZACAO_4RI_6RI.md](ATUALIZACAO_4RI_6RI.md)). Implantado no 1RI em 17/12/2026; 4RI e 6RI pelo roteiro do ATUALIZACAO_4RI_6RI.md. | **Sim** - `010_conferencias.sql` |

## 1. Backup antes de qualquer coisa

```bash
docker compose exec -T postgres pg_dump -U postgres cartorio_db > backup_$(date +%Y%m%d_%H%M%S)_antes_conferencia.sql
```

Marque também as imagens atuais para rollback (nomes do 1RI; em outro servidor confira com `docker images`):

```bash
docker tag sistema-cartorio-1-oficio-backend:latest sistema-cartorio-1-oficio-backend:rollback-conferencia
docker tag sistema-cartorio-1-oficio-frontend:latest sistema-cartorio-1-oficio-frontend:rollback-conferencia
```

## 2. Aplicar a migration 010 ANTES do código novo (ordem obrigatória)

`GET /api/protocolos` passa a fazer `LEFT JOIN` em `protocolo_conferencias`. **Sem a migration, a
listagem de protocolos dá 500.** Por isso aplique a migration antes de subir o código novo (o
código antigo simplesmente ignora a tabela nova, então é seguro aplicá-la antes).

Se o servidor ainda não tem o código novo no disco, traga só o arquivo da migration (ou faça o
`git pull` do passo 3 e aplique a migration **antes** do rebuild do passo 4 - o que importa é a
migration estar aplicada antes de o backend novo entrar no ar).

```bash
cat backend/migrations/010_conferencias.sql | docker compose exec -T postgres psql -U postgres -d cartorio_db
```

Idempotente: pode rodar de novo sem erro. Verificação:

```bash
docker compose exec -T postgres psql -U postgres -d cartorio_db -c "\d protocolo_conferencias"
```

Deve listar `id, protocolo_id, executado_por_id, enviado_por_id, enviado_em, prazo_limite, status,
puxado_por_id, distribuido_por_id, puxado_em, cancelado_por_id, cancelado_em, created_at,
updated_at`, mais o índice único parcial `uq_conferencias_pendente_por_protocolo`.

## 3. Atualizar o código

```bash
git status
```

Se houver alterações locais não commitadas, **pare e avise** - não descarte nada sem confirmar.

```bash
git pull origin main
```

No servidor do 1RI o pull é merge (não há fast-forward):

```bash
git -c user.name=DeployLocal -c user.email=deploy@1rimanaus pull --no-rebase --no-edit origin main
```

## 4. Rebuild e restart do backend e frontend

Não há volume montado com o host: só `restart` NÃO pega código novo.

```bash
docker compose up -d --build backend frontend
```

## 5. Checar os logs

```bash
docker compose logs --tail 50 backend
```

Não deve haver `relation "protocolo_conferencias" does not exist` (migration do passo 2 faltando).

## 6. Smoke test manual

1. Logar como Registrador A. Em Protocolos, num protocolo **em andamento** seu, clicar 🔎 "Enviar
   para Conferência" e confirmar. O protocolo vira **Concluído**, aparece a etiqueta "🔎 Na
   conferência - limite dd/mm hh:mm" (mesmo horário, próximo dia útil) e some o botão 🔎.
2. Em "Minha Produtividade" (A), o protocolo aparece em Concluído.
3. Menu lateral: "🔎 Fila de Conferência" com badge de quantidade. O card do protocolo mostra
   "⏱ Restam ..." e, para A, o botão Puxar fica desabilitado ("Você executou este protocolo").
4. Logar como Registrador B, abrir a fila, Puxar, escolher o serviço (ex.: "Revisão de Registro")
   e confirmar. O protocolo vai para **Em andamento** de B, com o prazo do serviço a partir do dia
   útil seguinte. Em "Minha Produtividade" de A a conclusão continua aparecendo.
5. Como Supervisor/Coordenador: selecionar protocolos na fila, "Distribuir", escolher Registrador
   e serviço. Tentar distribuir para quem executou deve ser recusado e listado no aviso.
6. Dashboard: card "NA CONFERÊNCIA" com total e "N atrasado(s)" (clicável).
7. Conferir o limite: `SELECT enviado_em, prazo_limite FROM protocolo_conferencias ORDER BY id DESC LIMIT 5;`
   (o limite deve ser o mesmo horário de Manaus do próximo dia útil).

## 7. Rollback

```bash
# imagens
docker tag sistema-cartorio-1-oficio-backend:rollback-conferencia sistema-cartorio-1-oficio-backend:latest
docker tag sistema-cartorio-1-oficio-frontend:rollback-conferencia sistema-cartorio-1-oficio-frontend:latest
docker compose up -d --no-build backend frontend
```

A tabela `protocolo_conferencias` pode ficar no banco (o código antigo a ignora). Protocolos
enviados para conferência continuam `concluido`; nada precisa ser desfeito. Não é necessário
restaurar o backup por causa desta feature.

## Observações

- `GET /api/protocolos/minha-produtividade`: o grupo "concluido" agora vem do histórico (ação
  `CONCLUSAO` do usuário no período), para a produtividade de quem executou não sumir quando o
  conferente puxa o protocolo. Uma linha por conclusão (o mesmo protocolo concluído duas vezes
  aparece duas vezes).
- Testes: `cd backend && npm test` (unitários). Os de integração
  (`tests/conferencia.integration.test.js`) exigem banco local descartável com a migration 010:
  `RUN_DB_TESTS=1 DB_HOST=localhost npm test`.
