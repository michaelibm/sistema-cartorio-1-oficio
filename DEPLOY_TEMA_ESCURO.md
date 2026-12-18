# Deploy do tema escuro (frontend)

Guia vivo desta feature: atualize a tabela a cada mudança, não crie outro arquivo.

| Commit | O que mudou | Precisa de migration? |
|---|---|---|
| (a preencher no commit) | Etapas 1 e 2: cores das telas do registrador em variáveis (`frontend/src/styles/tema.css`), tema escuro opcional com botão no menu, telas não convertidas presas no claro. Também remove o "EOF" que aparecia no rodapé de todas as telas (sobra no fim do `public/index.html`). | **Não** |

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
git pull origin main               # 1RI: merge com identidade local, ver ATUALIZACAO_4RI_6RI.md
docker compose up -d --build frontend
```

- Imagem: no 1RI `sistema-cartorio-1-oficio-frontend`; no 4RI/6RI `sistema-cartorio-frontend`.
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

## Como foi testado (18/12/2026)

- Build sem avisos novos e testes do frontend (`src/utils/tema.test.js`).
- Screenshots com Chrome sem janela (puppeteer-core), num banco local descartável com dados
  fictícios: 13 telas antes x depois no tema claro (a única diferença é o botão novo do menu) e
  todas no tema escuro, revisadas uma a uma. No escuro, os tons quentes (âmbar, laranja,
  amarelo) usam mais opacidade: com a mesma dos outros matizes eles viravam cinza sobre o azul
  do fundo.

## Próximas etapas (não feitas)

- **Etapa 3 - leitura fácil:** escurecer os cinzas de texto do tema claro (uns 70 pontos com
  contraste de cerca de 2,6:1, abaixo do mínimo de 4,5:1), aumentar as fontes menores
  (0,6 a 0,72rem) e opção "Tamanho do texto".
- **Etapa 4 - demais telas:** converter Relatórios, Serviços, Funcionários, Configurações,
  Login e a tela do Atendente, e tirá-las de `ROTAS_SO_TEMA_CLARO` em `frontend/src/App.jsx`.
