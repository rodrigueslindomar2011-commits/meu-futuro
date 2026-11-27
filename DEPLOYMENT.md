# Configuração para hospedagem

O serviço **não inicia em produção** enquanto estiver sem os requisitos abaixo. Isso é intencional: os dados do controlador e do contato de privacidade ainda estão pendentes, e os documentos legais precisam de revisão antes de publicação.

## Render

1. Publique o código no repositório conectado ao serviço Render.
2. Crie um Persistent Disk no serviço e monte-o em `/var/data`.
3. Configure as variáveis de ambiente do serviço:
   - `NODE_ENV=production`
   - `DATABASE_PATH=/var/data/meu-futuro.sqlite`
   - `PUBLIC_BASE_URL=https://meu-futuro-1.onrender.com`
   - `JWT_SECRET`: gere localmente com `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` e cole o resultado diretamente no painel do Render. Nunca o coloque no código, Git ou chat.
   - `LEGAL_CONTROLLER_NAME`: nome legal confirmado da pessoa ou empresa controladora.
   - `PRIVACY_CONTACT_EMAIL`: caixa de e-mail monitorada para solicitações de privacidade.
   - `LEGAL_REVIEW_APPROVED=true`: somente após revisão jurídica dos documentos e do fluxo para estudantes menores de idade.
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` e `SMTP_FROM`: credenciais de um provedor SMTP; os valores secretos devem ficar apenas no painel do Render.
   - `OPENROUTER_API_KEY`: opcional; configure apenas se a função de IA for ativada.
   - `GA_MEASUREMENT_ID`: opcional e público (formato `G-...`); sem ele, o analytics não carrega. Com ele, continua desligado até o visitante consentir.
4. Salve as variáveis e faça o deploy. O processo falhará com a lista de configurações ausentes se faltar algum requisito obrigatório.

## Dados, backups e credenciais

- O SQLite precisa ficar no Persistent Disk. O disco local efêmero do serviço pode perder contas em reinicializações ou novos deploys.
- Faça e teste backups do arquivo do banco; o Persistent Disk não substitui backup.
- Se alguma credencial antiga tiver sido exposta, revogue-a no provedor que a emitiu e gere outra antes de configurar o Render. Alterar apenas o código não invalida uma chave vazada.
- O site usa SQLite, que não oferece políticas RLS nativas. O servidor aplica autenticação por padrão às rotas privadas e valida a titularidade dos IDs antes de acessar registros.
- A configuração `LEGAL_REVIEW_APPROVED` é um bloqueio operacional, não uma certificação jurídica. O controlador precisa revisar bases legais, retenção, operadores, transferências e o tratamento de dados de crianças e adolescentes.
