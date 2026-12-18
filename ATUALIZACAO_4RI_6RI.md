# Atualização de dezembro/2026 no 4RI e no 6RI (roteiro para outra IA)

Este roteiro leva ao **4RI** e ao **6RI** a mesma atualização que foi implantada no
**1RI** em 17/12/2026. Siga na ordem, um servidor por vez (comece pelo **4RI**, que
tem folga de memória). Leia o [AGENTS.md](AGENTS.md) antes - as regras de lá valem
aqui (status fixo de protocolo, prazo, fuso, migrations manuais, nada destrutivo sem
o Michael).

## O que entra nesta atualização

| Item | O que muda | Migration? |
|---|---|---|
| **Fila de Conferência** | Botão 🔎 "Enviar para Conferência" em Protocolos (conclui e conta a produtividade), aba nova "Fila de Conferência" com limite de 24h úteis, puxar/distribuir para outro registrador, card no Dashboard. Detalhes e roteiro de teste em [DEPLOY_CONFERENCIA.md](DEPLOY_CONFERENCIA.md). | **Sim - 010** |
| **Correção do fuso das conclusões** | Dashboard, Histórico de Produção, Relatórios e API de Produtividade contavam as conclusões feitas depois das 16h de Manaus no dia seguinte (no 1RI eram 21% das conclusões). "Concluir" gravava `data_conclusao` com o dia UTC. "Minha Produtividade" lê as conclusões do histórico e o grupo "Em andamento" deixa de vir vazio. Regra em [AGENTS.md](AGENTS.md) ("dia das conclusões"). | Não |
| **Filtro por responsável no Dashboard** | Seletor "Responsável" ao lado do período. | Não |
| **Tema escuro (opcional)** | Botão "🌙 Tema escuro" no menu; as telas do registrador ganham versão escura. O tema claro fica igual, exceto os números de Ativos e Concluídos no Dashboard, agora na cor do cartão. Já está no `main` (commit `c8889d6`, no 1RI desde 18/12/2026) e vem junto no rebuild do frontend. Pode dar um conflito conhecido no pull (passo 3). Ver [DEPLOY_TEMA_ESCURO.md](DEPLOY_TEMA_ESCURO.md). | Não |
| **Frontend acumulado** | O 4RI e o 6RI estão com o frontend antigo (não foi reconstruído nos deploys de novembro). Reconstruí-lo traz também correções antigas, como o "VENCIDO um dia antes" (commit `3586652`). | - |

Depois da atualização, os totais de produtividade de **dias passados** podem mudar
(as conclusões da noite voltam para o dia certo). Isso é a correção, não um erro -
avise o Michael ao terminar.

## Antes de começar

- **Acesso:** as credenciais dos servidores **não** ficam no repositório. Peça ao Michael.
- O que se sabe dos servidores (de [DEPLOY_PRAZO_DATA_BASE.md](DEPLOY_PRAZO_DATA_BASE.md), confira):

| | 4RI | 6RI |
|---|---|---|
| Servidor | VPS Hostinger (`4rimanaus.aguia.net.br`), só o cartório + Traefik | VPS **compartilhada** com Traefik, n8n, Evolution, Portainer, Sisconf |
| Pasta | `/opt/sistema-cartorio` | `/opt/sistema-cartorio` |
| Backups | `/root/backups_cartorio/` | `/root/backups_cartorio/` |
| Imagens | `sistema-cartorio-backend` / `sistema-cartorio-frontend` | idem |
| Memória | ~3 GB livres: dá para reconstruir o frontend | **apertada**: avaliar antes de reconstruir o frontend (passo 5) |
| Fuso do SO | UTC | -03 (o código usa America/Manaus fixo; o banco deve estar em UTC - confira no passo 1) |

- **Nunca** pare, reinicie ou reconstrua outras aplicações do 6RI.
- **Nunca** rode testes de integração apontando para o banco de produção.
- Se algo sair do roteiro (conflito no `git`, migration com erro, memória insuficiente,
  erro 500 depois do deploy): **pare e avise o Michael** antes de improvisar.

## Passo 1 - Diagnóstico (só leitura)

```bash
cd /opt/sistema-cartorio
git status                       # alterações locais não commitadas? PARE e avise
git log --oneline -3
git fetch origin
git log --oneline HEAD..origin/main | wc -l
git merge-tree --write-tree --name-only HEAD origin/main   # CONFLICT: veja o passo 3; fora o caso conhecido de lá, PARE e avise
git log --oneline --no-merges origin/main..HEAD            # commits locais do servidor (personalizações)
docker compose ps
docker images | grep sistema-cartorio
free -m
df -h /
```

No banco (troque `postgres`/`cartorio_db` se o `.env` do servidor usar outros nomes):

```bash
docker compose exec -T postgres psql -U postgres -d cartorio_db -c "SHOW timezone;"
```

Deve ser `UTC` (ou `Etc/UTC`). Se for outro fuso, **não é bloqueio** (a correção usa o
fuso da sessão do banco), mas anote no registro.

Quais migrations já estão aplicadas (cada coluna `true` = aplicada):

```bash
docker compose exec -T postgres psql -U postgres -d cartorio_db <<'EOF'
SELECT
 COALESCE((SELECT bool_or(pg_get_constraintdef(oid) LIKE '%sem_prazo%') FROM pg_constraint WHERE conname = 'servicos_tipo_prazo_check'), false) AS m002,
 EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'servicos' AND column_name = 'visivel_atendimento') AS m003,
 (NOT EXISTS (SELECT 1 FROM usuarios WHERE cargo IN ('Auxiliar', 'Escrevente'))
   AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'usuarios_cargo_check')) AS m004,
 to_regclass('public.configuracoes') IS NOT NULL AS m005,
 EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'protocolos' AND column_name = 'devolvido_por_id') AS m006,
 EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'protocolos' AND column_name = 'situacao') AS m007,
 to_regclass('public.protocolo_encaminhamentos_atendimento') IS NOT NULL AS m008,
 EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'protocolos' AND column_name = 'prazo_base_data') AS m009,
 to_regclass('public.protocolo_conferencias') IS NOT NULL AS m010;
EOF
```

No 1RI, antes da atualização, deu tudo `true` menos `m010`. A 009 foi aplicada no 4RI e
no 6RI em 17/11/2026; as outras não estão documentadas para esses servidores.

Feriados de 2027 (o prazo dos serviços e o limite de 24h úteis da conferência usam a
tabela `feriados`):

```bash
docker compose exec -T postgres psql -U postgres -d cartorio_db -c "SELECT EXTRACT(YEAR FROM data)::int AS ano, COUNT(*) FROM feriados WHERE data >= '2026-12-01' GROUP BY 1 ORDER BY 1;"
```

Se não houver 2027, **avise o Michael** (sem eles, 01/01/2027 e os outros feriados contam
como dia útil). Não cadastre por conta própria: a lista é decisão do cartório.

## Passo 2 - Backup e tags de rollback

```bash
mkdir -p /root/backups_cartorio
docker compose exec -T postgres pg_dump -U postgres cartorio_db > /root/backups_cartorio/backup_<4ri|6ri>_$(date +%Y%m%d_%H%M%S)_antes_conferencia.sql
ls -lh /root/backups_cartorio/ | tail -3     # o arquivo novo tem que ter tamanho > 0
grep -c "PostgreSQL database dump complete" /root/backups_cartorio/<arquivo_novo>.sql   # tem que dar 1
docker tag sistema-cartorio-backend:latest  sistema-cartorio-backend:rollback-conferencia
docker tag sistema-cartorio-frontend:latest sistema-cartorio-frontend:rollback-conferencia
```

(O `pg_dump` 15.14+ termina o arquivo com uma linha `\unrestrict ...` depois da marca de fim:
por isso confira com `grep -c` no arquivo todo, não com `tail`.)

(Se os nomes das imagens forem outros, use os que apareceram no `docker images` do passo 1.)

## Passo 3 - Atualizar o código no disco

O servidor tem um merge local (código de 25/09 + merges posteriores), então o pull é merge:

```bash
git -c user.name=DeployLocal -c user.email=deploy@<4ri|6ri>manaus pull --no-rebase --no-edit origin main
git log --oneline -1
```

Os containers continuam rodando o código antigo até o passo 5.

**Conflito conhecido (aconteceu no 1RI em 18/12/2026):** `frontend/src/pages/Usucapiao.jsx`.
Ele aparece quando o servidor tem um commit local que personaliza o texto do rodapé da janela
de envio de e-mail. No 1RI o commit é "personalizacoes locais do 1o Oficio" e o texto é
`Enviando como <strong>registros@1rimanaus.com.br</strong> via SMTP`. O tema trocou as cores
dessas mesmas linhas. Resolução: ficar com a versão do GitHub e reaplicar a linha local.

```bash
git diff --name-only --diff-filter=U        # tem que ser SO frontend/src/pages/Usucapiao.jsx
git log -p --no-merges origin/main..HEAD -- frontend/src/pages/Usucapiao.jsx   # a linha local (+)
git checkout --theirs -- frontend/src/pages/Usucapiao.jsx
grep -c 'Enviando via SMTP configurado' frontend/src/pages/Usucapiao.jsx       # tem que dar 1
sed -i 's|Enviando via SMTP configurado|<texto local do servidor, igual ao do git log -p>|' frontend/src/pages/Usucapiao.jsx
git diff origin/main -- frontend/src/pages/Usucapiao.jsx   # SO a linha local pode aparecer
git add frontend/src/pages/Usucapiao.jsx
git -c user.name=DeployLocal -c user.email=deploy@<4ri|6ri>manaus commit --no-edit
git diff --name-only origin/main HEAD       # SO os arquivos dos commits locais do passo 1
```

Se o conflito for em outro arquivo, se a personalização for diferente de uma troca de texto, ou
se alguma conferência acima não bater: `git merge --abort`, **pare e avise o Michael**.
No texto do `sed`, ponha `\` antes de `|`, `&` e `\`, se aparecerem (são especiais para o `sed`).

## Passo 4 - Migrations (ANTES do rebuild)

O backend novo faz `JOIN` em `protocolo_conferencias` na listagem de protocolos: **sem a
010, a lista de Protocolos dá erro 500.** Aplique, em ordem, **só as que deram `false`** no
passo 1, e sempre a 010:

```bash
cat backend/migrations/0XX_nome.sql | docker compose exec -T postgres psql -U postgres -d cartorio_db
```

- **Cuidado com a 004** (`normaliza_cargos`): ela troca o cargo `Auxiliar` por `Registrador`
  e `Escrevente` por `Coordenador`. Se ela deu `false`, rode antes
  `SELECT cargo, COUNT(*) FROM usuarios GROUP BY 1;` e **pergunte ao Michael** antes de aplicar.
- Todas são idempotentes; se uma der erro, **pare** e avise (não siga para o rebuild).
- Rode de novo a consulta de detecção do passo 1: tudo tem que dar `true`.

## Passo 5 - Rebuild

**4RI** (tem memória):

```bash
docker compose up -d --build backend frontend
```

**6RI** (memória apertada; foi assim em novembro):

```bash
docker compose build backend && docker compose up -d --no-deps backend
free -m
```

O frontend do React precisa de uns **1,5 a 2 GB livres** para compilar. Se o `free -m`
mostrar `available` acima disso:

```bash
docker compose build frontend && docker compose up -d --no-deps frontend
```

Se **não** houver memória: **não** reconstrua o frontend e **não** pare outras aplicações.
O backend novo funciona com o frontend antigo (só não aparecem as telas novas). Avise o
Michael e anote no registro como pendência (alternativas: rodar fora do horário de pico, ou
construir a imagem em outra máquina e levar com `docker save | ssh ... docker load`).

## Passo 6 - Verificação

```bash
docker compose ps
docker compose logs --tail 50 backend      # sem "does not exist" (migration faltando)
curl -s -o /dev/null -w "conferencia sem token: %{http_code}\n" http://localhost:5000/api/conferencia   # 401
```

(Se a porta do backend não for 5000 no host, use `docker compose exec backend` com `wget -qO-` ou
confira o `docker-compose.yml`.)

As consultas que o código novo faz rodam no banco do servidor (só leitura):

```bash
docker compose exec -T postgres psql -U postgres -d cartorio_db <<'EOF'
SELECT COUNT(*) AS protocolos_listados FROM protocolos p
  LEFT JOIN protocolo_conferencias cf ON cf.protocolo_id = p.id AND cf.status = 'pendente';
SELECT COUNT(*) AS na_fila FROM protocolo_conferencias c JOIN protocolos p ON p.id = c.protocolo_id
  WHERE c.status = 'pendente' AND p.status = 'concluido';
SELECT NULLIF(regexp_replace(COALESCE(to_jsonb(p)->>'prioridade', ''), '[^0-9]', '', 'g'), '')::int AS prioridade
  FROM protocolos p LIMIT 1;
EOF
```

Se o frontend foi reconstruído, confira que o site novo está no ar (troque a porta/host
pelos do servidor):

```bash
JS=$(curl -s http://localhost:3001/ | grep -o 'static/js/main[^"]*\.js' | head -1)
curl -s http://localhost:3001/$JS | grep -c 'Fila de Confer'     # >= 1
curl -s http://localhost:3001/$JS | grep -c 'aguia_tema'         # >= 1 se o main já tinha o tema escuro
```

Impacto da correção do fuso (opcional, para o registro - mostra quantas conclusões dos
últimos 30 dias estavam no dia errado):

```bash
docker compose exec -T postgres psql -U postgres -d cartorio_db -c "SELECT COUNT(*) FILTER (WHERE (created_at AT TIME ZONE 'America/Manaus')::date <> (created_at::timestamptz AT TIME ZONE 'America/Manaus')::date) AS no_dia_errado, COUNT(*) AS total FROM historico WHERE acao = 'CONCLUSAO' AND created_at > NOW() - interval '30 days';"
```

O teste pelas telas (Registrador A envia, Registrador B puxa, Supervisor distribui) precisa
de login no sistema: peça ao Michael para fazer o roteiro do passo 6 de
[DEPLOY_CONFERENCIA.md](DEPLOY_CONFERENCIA.md).

## Rollback (se precisar)

```bash
docker tag sistema-cartorio-backend:rollback-conferencia  sistema-cartorio-backend:latest
docker tag sistema-cartorio-frontend:rollback-conferencia sistema-cartorio-frontend:latest
docker compose up -d --no-build --no-deps backend frontend
```

A tabela `protocolo_conferencias` pode ficar no banco (o código antigo a ignora). Protocolos
enviados para conferência continuam `concluido`. Não restaure o backup sem falar com o
Michael (perderia o que foi feito depois dele).

## Pendências conhecidas (fora desta atualização - não resolver sem pedido)

- Feriados de 2027 (passo 1).
- Tabela `protocolo_sessoes` não existe no 4RI nem no 6RI: Iniciar/Pausar sessão dão erro 500.
- Painel da TV e painel da Corregedoria (`/api/painel/dados`) contam "concluídos" pelo status
  atual e pelo responsável atual: depois da conferência, o crédito aparece para o conferente.
  Mudar isso altera a API externa da Corregedoria - decisão do Michael.
- 6RI: recálculo de prazos dos protocolos puxados antes de 11/11 ainda não autorizado
  ([DEPLOY_PRAZO_DATA_BASE.md](DEPLOY_PRAZO_DATA_BASE.md)).
- API de produtividade (`/api/produtividade/*`, com nomes) e painel (`/api/painel/dados`) ficam
  **públicos** enquanto não houver chave (nem `PAINEL_API_KEY` no `.env`, nem chave gerada em
  Configurações -> Painel Externo): é o comportamento do `middleware/apiKey.js`, anterior a esta
  atualização. No 1RI elas respondem 200 sem chave. Criar a chave obriga a configurá-la no
  painel externo que consome a API - decisão do Michael; só registre o que encontrar.
- Ainda há `CURRENT_DATE` (dia UTC) em 31 pontos do backend (alertas, painel, relatórios,
  `atrasados_atual` da API de produtividade): entre 20h e meia-noite de Manaus um protocolo que
  vence no dia pode aparecer como atrasado. Fora do expediente; correção separada.

## Registro (preencha ao terminar cada servidor e faça commit deste arquivo)

| Cartório | Data | Commit no servidor | Backup | Migrations aplicadas | Frontend reconstruído? | Observações |
|---|---|---|---|---|---|---|
| 1RI | 17/12/2026 | `5866a16` (merge de `18c0773`) | `~/backups_cartorio/backup_20261217_101752_antes_conferencia.sql` (9,8 MB) | 010 | sim (build de ~1 min) | Referência. 410 de 1.948 conclusões dos últimos 30 dias estavam no dia errado. Logo após o deploy, a API dava 26 conclusões de hoje (cálculo antigo: 45). Logs sem erro; 401 sem token. |
| 1RI (tema escuro) | 18/12/2026 | `b538dea` (merge de `c8889d6`) | não precisou (sem mudança no banco); imagem `rollback-tema` | nenhuma | sim (build de ~40 s, fora do ar ~3 s, só o frontend) | Conflito conhecido em `Usucapiao.jsx` (passo 3) resolvido mantendo o e-mail do 1º Ofício. Detalhes em [DEPLOY_TEMA_ESCURO.md](DEPLOY_TEMA_ESCURO.md). |
| 4RI | | | | | | |
| 6RI | | | | | | |

Mensagem de commit sugerida (português, sem aspas duplas dentro):
`docs: registra atualizacao de dezembro no <4RI|6RI>`
