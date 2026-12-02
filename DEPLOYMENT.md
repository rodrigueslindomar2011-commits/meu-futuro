# Configuração para hospedagem

O serviço **não inicia em produção** enquanto estiver sem os requisitos abaixo. Isso é intencional: os dados do controlador e do contato de privacidade ainda estão pendentes, e os documentos legais precisam de revisão antes de publicação.

## Execução local

1. Use Node.js `>=22.9.0` (requisitos de `tar` e `node-gyp`).
2. Copie `.env.example` para `.env` e preencha `JWT_SECRET` com um valor aleatório de pelo menos 32 bytes.
3. Execute `npm ci` e `npm start`.
4. O banco SQLite local é criado em `backend/database.db` por padrão. Para outro local, configure `DATABASE_PATH` com um caminho absoluto.

## Banco de dados

O driver é selecionado explicitamente por `DATABASE_PROVIDER`:

- `sqlite` (padrão): mantém o banco existente em `DATABASE_PATH`; uma variável `DATABASE_URL` presente não troca o driver.
- `postgres`: usa `DATABASE_URL` no backend e exige TLS com verificação de certificado em produção. O pool tem no máximo cinco conexões. `DATABASE_SSL=false` só pode desativar TLS fora de produção.

As rotas mantêm a interface de callbacks existente para preservar o comportamento SQLite. No modo PostgreSQL, o adaptador converte placeholders, IDs auto-incrementais, `lastID`/`changes`, `datetime()` e transações. As 15 tabelas da aplicação são criadas pelo servidor, com uma tabela adicional `schema_migrations` para registrar a versão inicial do esquema.

O adaptador PostgreSQL foi validado em um projeto Neon de staging. Foram testados a conexão real, a criação das 16 tabelas, a consulta das perguntas, o cadastro, o login, a consulta do próprio perfil, o bloqueio de acesso ao perfil de outro aluno e o logout. A importação do banco SQLite original para PostgreSQL ainda não foi executada. O banco Neon utilizado nesta validação é de staging e não deve ser tratado como banco de produção.

### Ensaio controlado SQLite → PostgreSQL

1. Prepare um arquivo SQLite separado contendo somente dados sintéticos; não aponte o processo para o banco ativo do projeto.
2. Crie um banco Neon descartável para staging. Inicialize o esquema executando o servidor uma vez com `DATABASE_PROVIDER=postgres` e `DATABASE_URL` configurada no ambiente do processo; encerre o servidor antes da importação.
3. Configure `SQLITE_SOURCE_PATH`, `SQLITE_BACKUP_PATH` (caminho novo, ainda inexistente), `STAGING_DATABASE_URL`, `MIGRATION_SOURCE_IS_SYNTHETIC=true` e `MIGRATION_STAGING_CONFIRMATION=IMPORT_SYNTHETIC_DATA_TO_EMPTY_STAGING` no ambiente do processo. O script **não** carrega `.env` nem usa `DATABASE_URL`.
4. Execute `npm run db:migrate:staging`. O script cria um backup SQLite pela API de backup, valida sua integridade, bloqueia o SQLite padrão do repositório, exige contas sintéticas `@example.test` e tabelas staging vazias (exceto perguntas padrão idênticas), importa em uma transação, preserva IDs, ajusta sequências e compara contagens e conteúdo. Falhas interrompem a transação; o SQLite original e o backup não são alterados.
5. Valide login, cadastro, perfil, questionário, exportação, exclusão e isolamento manual/automatizado no staging. Antes de iniciar a aplicação após importar, mantenha o tráfego de usuários desativado.

O importador recusa produção e só aceita o nome explícito `STAGING_DATABASE_URL`; ainda depende de confirmação do operador de que o arquivo de origem é sintético e o banco de destino é descartável. Não execute esse ensaio até obter e testar um SQLite sintético e uma URL de staging apropriada. A reversão pós-importação deve ser feita restaurando o snapshot/branch de staging anterior; não há rotina para apagar automaticamente o banco destino.

Para executar a suíte de integração contra um PostgreSQL descartável, configure `TEST_DATABASE_PROVIDER=postgres`, `TEST_DATABASE_URL` e `TEST_DATABASE_CONFIRMATION=disposable-staging-database` no ambiente do processo que executa `npm test`. Não use uma URL de produção nem um banco com dados reais; a suíte cria contas de teste e não limpa o banco remoto ao terminar. Sem esses três valores, os testes seguem usando SQLite temporário.

## Render

### Comandos

- **Build Command:** `npm ci`
- **Start Command:** `npm start`
- **Runtime:** Node.js `>=22.9.0`; o Render define `PORT` e o servidor o utiliza.

O servidor serve o frontend de `frontend/` e a API no mesmo serviço Express. Em produção, a inicialização falha intencionalmente se faltarem configuração de autenticação, URL HTTPS pública, configuração do banco selecionado e dados legais aprovados.

### SQLite persistente

O plano Free do Render não oferece Persistent Disk; seu filesystem local é descartado em restart, spin-down e redeploy. Portanto, **não use SQLite no serviço Free para contas ou dados que devam persistir**. Para continuar com o banco atual sem migração, use um Web Service pago e anexe um Persistent Disk montado em `/var/data`; configure `DATABASE_PATH=/var/data/meu-futuro.sqlite`. O disco tem cobrança própria (a página de preços consultada informa US$ 0,25/GB/mês), além do custo do serviço. Um disk limita o serviço a uma instância e interrompe zero-downtime deploys. Confira os preços e limites atuais antes de criar recursos pagos.

Um Render Web Service Free pode servir apenas para demonstração sem dados reais e sem expectativa de persistência; não é a opção recomendada para testar fluxos que criam contas.

### Variáveis no painel do Render

Configure segredos diretamente no painel, nunca em Git, frontend, chat ou `render.yaml`:

- Obrigatórias para iniciar em produção: `NODE_ENV=production`, `DATABASE_PROVIDER=postgres` e `DATABASE_URL` (ou `DATABASE_PROVIDER=sqlite` e `DATABASE_PATH` absoluto em Persistent Disk), `PUBLIC_BASE_URL` com a URL HTTPS real do serviço, `JWT_SECRET` (mínimo 32 bytes), `LEGAL_CONTROLLER_NAME`, `PRIVACY_CONTACT_EMAIL` e `LEGAL_REVIEW_APPROVED=true` somente após aprovação jurídica.
- SMTP é opcional para o restante da aplicação. Até que `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` e `SMTP_FROM` estejam todos configurados e o servidor verifique a conexão, a rota de recuperação retorna HTTP 503; não confirma que um e-mail foi enviado. O SMTP do serviço Free do Render não pode sair pelas portas 25, 465 ou 587. O envio real não foi testado.
- O recurso de IA é opcional: `OPENROUTER_API_KEY` fica apenas no backend. O modelo configurado é `openai/gpt-5.6-luna`. O identificador foi conferido no catálogo público OpenRouter, mas a chamada autenticada não foi executada.
- Analytics é opcional: `GA_MEASUREMENT_ID` é um identificador público. O script do GA4 só deve carregar após consentimento válido para analytics.

`DATABASE_URL` é consumida apenas quando `DATABASE_PROVIDER=postgres`. Não altere o provedor até concluir backup, importação sintética e testes de comparação; mantenha o SQLite original intacto.

### Processo de criação no painel

1. Crie/conecte o Web Service ao repositório correto e à branch aprovada; confira o plano e a cobrança antes de habilitar o disk.
2. Use os comandos e as variáveis acima. Defina `PUBLIC_BASE_URL` para a URL real do serviço, não para o exemplo de outro ambiente.
3. Anexe o disk antes do primeiro uso com dados, monte-o em `/var/data` e confirme que `DATABASE_PATH` aponta para dentro desse mount.
4. Faça um backup inicial e teste a restauração. O disk não substitui backups; snapshots e opções de recuperação dependem do plano.

### Dados, backups e credenciais

- O SQLite só persiste em Render se estiver em Persistent Disk. Arquivos fora do mount são efêmeros.
- Um disco SQLite deve ser usado por uma única instância; não escale horizontalmente o serviço.
- Neon oferece PostgreSQL em plano Free, e o backend possui um adaptador PostgreSQL validado em um projeto de staging. A conexão real, a criação das 16 tabelas e os principais fluxos da aplicação foram testados. A importação do banco SQLite original ainda não foi executada. A camada gratuita tem limites e não substitui uma estratégia de backup/recuperação para dados reais.
- Se alguma credencial tiver sido exposta, revogue-a no provedor e gere outra. Alterar apenas o código não invalida uma chave vazada.
- SQLite não oferece RLS nativa; o isolamento depende das verificações de identidade e autorização do servidor.
- `LEGAL_REVIEW_APPROVED` é um bloqueio operacional, não uma certificação jurídica. A aprovação deve vir do responsável após revisão de bases legais, retenção, operadores, transferências e tratamento de dados de crianças e adolescentes.

Preços e limites consultados em 02/12/2026: [Render Free](https://render.com/docs/free), [Render Persistent Disks](https://render.com/docs/disks), [Render Pricing](https://render.com/pricing) e [Neon Pricing](https://neon.com/pricing). Confirme os valores atuais no painel antes de contratar.
