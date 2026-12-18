# Deploy do tema escuro (frontend)

Guia vivo desta feature: atualize a tabela a cada mudança, não crie outro arquivo.

| Commit | O que mudou | Precisa de migration? |
|---|---|---|
| `c8889d6` | Etapas 1 e 2: cores das telas do registrador em variáveis (`frontend/src/styles/tema.css`), tema escuro opcional com botão no menu, telas não convertidas presas no claro. Dashboard: números de Ativos e Concluídos na cor do próprio cartão. Também remove o "EOF" que aparecia no rodapé de todas as telas (sobra no fim do `public/index.html`). | **Não** |

## O que muda para o usuário

- Botão **"🌙 Tema escuro"** no menu lateral, acima de "Sair" (vira **"☀️ Tema claro"** quando o
  escuro está ligado). Não aparece para o Atendente.
- A escolha fica no navegador: cada computador guarda a sua. O padrão é o claro.
- **Tema claro:** idêntico ao anterior (comparado pixel a pixel), exceto o botão novo e, no
  Dashboard, os números dos cartões Ativos (agora azul) e Concluídos (agora verde), que passaram
  a ter a cor do próprio cartão, como Atrasados e Vencendo já tinham (pedido do Michael no teste).
- **Telas com tema escuro:** Dashboard, Protocolos, Fila de Atendimento (registrador), Fila de
  Conferência, Usucapião, Minha Produtividade, Histórico e Devolução.
- **Continuam claras** mesmo com o escuro ligado: Relatórios, Tipos de Serviço, Funcionários,
  Configurações, Login, tela do Atendente e Painel da TV.

## Deploy (só o frontend; backend e banco não mudam)

No diretório do projeto no servidor:

```bash
git status        # se houver alteração local não commitada, pare e avise
docker images | grep frontend      # nome da imagem do frontend
docker tag <imagem-frontend>:latest <imagem-frontend>:rollback-tema
git pull origin main               # merge com identidade local, ver ATUALIZACAO_4RI_6RI.md
docker compose build frontend      # o sistema atual continua no ar durante o build
docker compose up -d --no-deps frontend   # troca só o frontend (no 1RI ficou ~3 s fora do ar)
```

- `--no-deps` garante que só o frontend seja recriado; sem ele, o `up` também cuida das
  dependências (backend e banco).
- Imagem: no 1RI `sistema-cartorio-1-oficio-frontend`; no 4RI/6RI `sistema-cartorio-frontend`.
- **Conflito conhecido no pull:** `frontend/src/pages/Usucapiao.jsx`, se o servidor tiver um
  commit local que personaliza o texto do rodapé da janela de e-mail. O 1RI tem: `Enviando como
  <strong>registros@1rimanaus.com.br</strong> via SMTP`. O tema trocou as cores dessas mesmas
  linhas. A resolução é ficar com a versão do GitHub e reaplicar a linha local. Os comandos, com
  a conferência, estão no passo 3 do [ATUALIZACAO_4RI_6RI.md](ATUALIZACAO_4RI_6RI.md).
  Qualquer outro conflito: pare e avise o Michael.
- 6RI: memória apertada - siga a regra do passo 5 do [ATUALIZACAO_4RI_6RI.md](ATUALIZACAO_4RI_6RI.md)
  antes de reconstruir o frontend.

## Verificação

```bash
JS=$(curl -s http://localhost:3001/ | grep -o 'static/js/main[^"]*\.js' | head -1)
curl -s http://localhost:3001/$JS | grep -c 'aguia_tema'   # >= 1 (tema no bundle)
curl -s http://localhost:3001/ | grep -c 'EOF'             # 0
```

(Troque a porta 3001 pela do servidor, se for outra.)

Teste manual: logar como Registrador, clicar "🌙 Tema escuro", passar pelas telas, recarregar
(F5): continua escuro, sem piscar branco. "☀️ Tema claro" volta ao normal.

## Rollback

```bash
docker tag <imagem-frontend>:rollback-tema <imagem-frontend>:latest
docker compose up -d --no-build frontend
```

Não há nada no banco para desfazer.

## Registro de deploy

| Cartório | Data | Commit no servidor | Volta | Observações |
|---|---|---|---|---|
| 1RI | 18/12/2026 | `b538dea` (merge de `c8889d6`) | imagem `sistema-cartorio-1-oficio-frontend:rollback-tema` | Conflito em `Usucapiao.jsx` resolvido mantendo o e-mail do 1º Ofício; fora isso, o servidor ficou igual ao GitHub mais as 6 personalizações locais. Build de ~40 s, fora do ar ~3 s, backend e banco intocados. Conferido: tema no bundle, sem "EOF", API pelo nginx (401 sem login), tela de entrada no Chrome sem erro de código nos dois temas. |
| 4RI | | | | Vai junto com a [atualização de dezembro](ATUALIZACAO_4RI_6RI.md). |
| 6RI | | | | Idem. |

## Como foi testado (18/12/2026)

- Build sem avisos novos e testes do frontend (`src/utils/tema.test.js`).
- Screenshots com Chrome sem janela (puppeteer-core), num banco local descartável com dados
  fictícios: 13 telas antes x depois no tema claro (a única diferença é o botão novo do menu) e
  todas no tema escuro, revisadas uma a uma. No escuro, os tons quentes (âmbar, laranja,
  amarelo) usam mais opacidade: com a mesma dos outros matizes eles viravam cinza sobre o azul
  do fundo.
- Prévia local para o Michael testar: backend do repositório e o mesmo banco descartável, sem
  Docker (não está instalado na máquina de desenvolvimento). O nginx do Docker não interfere no
  tema: não tem CSP que bloqueie o script do `index.html` e não guarda o `index.html` em cache.
  Foram 20 verificações clicando no botão: liga e desliga, recarregar mantém a escolha, as telas
  convertidas abrem no escuro, as não convertidas ficam claras, o Atendente não vê o botão e o
  Login fica claro. O Michael testou e pediu os números coloridos nos cartões do Dashboard.

## Achados anteriores ao tema (não corrigidos)

- `public/index.html` pede `icons/icon-32x32.png` e `icons/icon-16x16.png`, que não existem
  (404 em produção; o navegador usa os outros ícones).
- No banco de teste: datas em formato ISO (`2026-12-18`) em Protocolos e Devolução, ".000Z" no
  eixo do gráfico de Relatórios e a Devolução do Supervisor mais larga que a janela. Conferir
  no sistema real antes de corrigir.

## Próximas etapas (não feitas)

- **Etapa 3 - leitura fácil:** escurecer os cinzas de texto do tema claro (uns 70 pontos com
  contraste de cerca de 2,6:1, abaixo do mínimo de 4,5:1), aumentar as fontes menores
  (0,6 a 0,72rem) e opção "Tamanho do texto".
- **Etapa 4 - demais telas:** converter Relatórios, Serviços, Funcionários, Configurações,
  Login e a tela do Atendente, e tirá-las de `ROTAS_SO_TEMA_CLARO` em `frontend/src/App.jsx`.
