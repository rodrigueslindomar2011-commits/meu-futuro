// ============================================================
// MEU FUTURO
// SERVIDOR PRINCIPAL
// ============================================================

const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const helmet = require("helmet");
const path = require("path");
const { createDatabase } = require("./database");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const OpenAI = require("openai");
const nodemailer = require("nodemailer");
const { rateLimit } = require("express-rate-limit");

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_SECRET_CONFIGURED =
    Boolean(JWT_SECRET) &&
    Buffer.byteLength(JWT_SECRET) >= 32;
const IS_PRODUCTION =
    process.env.NODE_ENV === "production" ||
    Boolean(process.env.RENDER);
const DATABASE_PROVIDER =
    String(process.env.DATABASE_PROVIDER || "sqlite").trim().toLowerCase();
const SESSION_COOKIE = "meu_futuro_session";
const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const TERMS_VERSION = "1.0";
const PRIVACY_VERSION = "1.0";
const LEGAL_CONTROLLER_NAME =
    String(process.env.LEGAL_CONTROLLER_NAME || "").trim();
const PRIVACY_CONTACT_EMAIL =
    String(process.env.PRIVACY_CONTACT_EMAIL || "").trim();
const PRIVACY_CONTACT_IS_VALID =
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(PRIVACY_CONTACT_EMAIL) &&
    !isLegalPlaceholder(PRIVACY_CONTACT_EMAIL);
const PUBLIC_BASE_URL =
    String(process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
const AUTH_CONFIGURATION_ERROR =
    "A autenticação está indisponível. Configure JWT_SECRET nas variáveis de ambiente do servidor.";

if (!["sqlite", "postgres"].includes(DATABASE_PROVIDER)) {
    throw new Error("DATABASE_PROVIDER deve ser sqlite ou postgres.");
}

function isLegalPlaceholder(value) {
    return (
        !value ||
        /placeholder|preencher|ainda não informado|não definido|todo/i.test(value)
    );
}

function isUniqueConstraintError(error) {
    return error?.code === "23505" ||
        /UNIQUE constraint failed|duplicate key value violates unique constraint/i
            .test(String(error?.message || ""));
}

function isValidProductionBaseUrl(value) {
    try {
        return new URL(value).protocol === "https:";
    } catch {
        return false;
    }
}

const SMTP_PORT = Number(process.env.SMTP_PORT);
const SMTP_CONFIGURED = Boolean(
    process.env.SMTP_HOST &&
    Number.isInteger(SMTP_PORT) &&
    SMTP_PORT > 0 &&
    SMTP_PORT <= 65535 &&
    process.env.SMTP_USER &&
    process.env.SMTP_PASSWORD &&
    process.env.SMTP_FROM
);

const EMAIL_TRANSPORT = SMTP_CONFIGURED
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: SMTP_PORT,
        secure: process.env.SMTP_SECURE === "true",
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASSWORD
        }
    })
    : null;

if (!JWT_SECRET_CONFIGURED) {
    console.error(
        "JWT_SECRET ausente ou menor que 32 bytes. Login e rotas protegidas estarão indisponíveis."
    );
}

if (IS_PRODUCTION) {
    const databaseConfiguration = DATABASE_PROVIDER === "postgres"
        ? { DATABASE_URL: Boolean(process.env.DATABASE_URL) }
        : {
            DATABASE_PATH:
                Boolean(process.env.DATABASE_PATH) &&
                path.isAbsolute(process.env.DATABASE_PATH)
        };
    const requiredConfiguration = {
        JWT_SECRET: JWT_SECRET_CONFIGURED,
        PUBLIC_BASE_URL: isValidProductionBaseUrl(PUBLIC_BASE_URL),
        LEGAL_CONTROLLER_NAME: !isLegalPlaceholder(LEGAL_CONTROLLER_NAME),
        PRIVACY_CONTACT_EMAIL: PRIVACY_CONTACT_IS_VALID,
        LEGAL_REVIEW_APPROVED:
            process.env.LEGAL_REVIEW_APPROVED === "true",
        ...databaseConfiguration
    };

    const missingConfiguration = Object.entries(
        requiredConfiguration
    )
        .filter(([, configured]) => !configured)
        .map(([name]) => name);

    if (missingConfiguration.length > 0) {
        throw new Error(
            `Configuração de produção incompleta: ${missingConfiguration.join(", ")}`
        );
    }
}

if (IS_PRODUCTION && !EMAIL_TRANSPORT) {
    console.warn(
        "SMTP não configurado. A recuperação de senha por e-mail permanecerá indisponível."
    );
}

function opcoesCookieSessao() {
    return {
        httpOnly: true,
        secure: IS_PRODUCTION,
        sameSite: "lax",
        path: "/",
        maxAge: SESSION_DURATION_MS
    };
}

function obterCookie(req, nome) {
    const cookieEncontrado = (req.headers.cookie || "")
        .split(";")
        .map(item => item.trim())
        .find(item => item.startsWith(`${nome}=`));

    return cookieEncontrado
        ? cookieEncontrado.slice(nome.length + 1)
        : "";
}

function autenticarToken(req, res, next) {

    if (!JWT_SECRET_CONFIGURED) {
        return res.status(503).json({
            sucesso: false,
            erro: AUTH_CONFIGURATION_ERROR
        });
    }

    if (req.usuario) {
        return next();
    }

    const tokenCookie =
        obterCookie(req, SESSION_COOKIE);
    const token = tokenCookie;

    if (!token) {
        return res.status(401).json({
            sucesso: false,
            erro: "Token de autenticação não informado."
        });
    }

    try {

        const usuario = jwt.verify(
            token,
            JWT_SECRET
        );

        if (!Number.isInteger(Number(usuario.id)) || Number(usuario.id) <= 0) {
            return res.status(401).json({
                sucesso: false,
                erro: "Token inválido."
            });
        }

        db.get(
            `
            SELECT alunos.id AS aluno_id, versoes_autenticacao.versao
            FROM alunos
            LEFT JOIN versoes_autenticacao
                ON versoes_autenticacao.aluno_id = alunos.id
            WHERE alunos.id = ?
            `,
            [Number(usuario.id)],
            (erroVersao, registroVersao) => {
                if (erroVersao) {
                    console.error(
                        "Erro verificando versão da sessão:",
                        erroVersao.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro: "Não foi possível validar a sessão."
                    });
                }

                if (!registroVersao) {
                    return res.status(401).json({
                        sucesso: false,
                        erro: "Conta não encontrada."
                    });
                }

                const versaoAtual = Number(registroVersao.versao || 0);

                if (Number(usuario.ver || 0) !== versaoAtual) {
                    return res.status(401).json({
                        sucesso: false,
                        erro: "Sessão encerrada. Entre novamente."
                    });
                }

                req.usuario = usuario;
                next();
            }
        );

    } catch (erro) {

        console.error(
            "Token inválido ou expirado:",
            erro.message
        );

        return res.status(401).json({
            sucesso: false,
            erro: "Token inválido ou expirado."
        });

    }

}
// ============================================================
// CONFIGURAÇÃO
// ============================================================

const app = express();
const PORT = process.env.PORT || 3000;

// Frontend está uma pasta acima de backend
const FRONTEND_DIR = path.join(__dirname, "../frontend");

// Banco principal
const DB_PATH = process.env.DATABASE_PATH
    ? path.resolve(process.env.DATABASE_PATH)
    : path.join(__dirname, "database.db");

// ============================================================
// MIDDLEWARES
// ============================================================

if (process.env.RENDER) {
    app.set("trust proxy", 1);
}

const cspDirectives = {
    defaultSrc: ["'self'"],
    scriptSrc: [
        "'self'",
        "'unsafe-inline'",
        "https://cdn.jsdelivr.net",
        "https://www.googletagmanager.com"
    ],
    scriptSrcAttr: ["'unsafe-inline'"],
    styleSrc: [
        "'self'",
        "'unsafe-inline'",
        "https://fonts.googleapis.com"
    ],
    fontSrc: [
        "'self'",
        "https://fonts.gstatic.com",
        "data:"
    ],
    imgSrc: [
        "'self'",
        "data:",
        "https://images.unsplash.com"
    ],
    connectSrc: [
        "'self'",
        "https://www.google-analytics.com",
        "https://analytics.google.com"
    ],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"]
};

if (IS_PRODUCTION) {
    cspDirectives.upgradeInsecureRequests = [];
}

app.use(helmet({
    contentSecurityPolicy: {
        directives: cspDirectives
    },
    referrerPolicy: {
        policy: "no-referrer"
    }
}));

const configuredOrigin = isValidProductionBaseUrl(PUBLIC_BASE_URL)
    ? new URL(PUBLIC_BASE_URL).origin
    : "";

function isAllowedRequestOrigin(origin) {
    if (!origin) return true;
    const isLocalOrigin =
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

    return (
        (!IS_PRODUCTION && isLocalOrigin) ||
        (configuredOrigin && origin === configuredOrigin)
    );
}

app.use(cors({
    origin(origin, callback) {
        if (isAllowedRequestOrigin(origin)) {
            return callback(null, true);
        }

        return callback(null, false);
    },
    credentials: true
}));

app.use("/api", (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        return next();
    }

    if (isAllowedRequestOrigin(req.get("origin"))) {
        return next();
    }

    return res.status(403).json({
        sucesso: false,
        erro: "Origem da solicitação não autorizada."
    });
});

const apiRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        sucesso: false,
        erro: "Muitas solicitações. Aguarde alguns minutos e tente novamente."
    }
});

app.use("/api", apiRateLimit);

app.use(express.json({ limit: "5mb" }));

app.use(express.urlencoded({ extended: true, limit: "5mb" }));

const authRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        sucesso: false,
        erro: "Muitas tentativas. Aguarde alguns minutos e tente novamente."
    }
});

const publicApiRoutes = new Set([
    "POST /api/login",
    "POST /api/logout",
    "POST /api/cadastro",
    "POST /api/recuperar-senha",
    "POST /api/alterar-senha",
    "GET /api/teste-vocacional/perguntas",
    "GET /api/possibilidades",
    "GET /api/ia/status",
    "GET /api/config/public"
]);

app.use((req, res, next) => {
    if (!req.path.startsWith("/api")) {
        return next();
    }

    const pathSemBarraFinal =
        req.path.length > 1
            ? req.path.replace(/\/+$/, "")
            : req.path;
    const chaveRota =
        `${req.method} ${pathSemBarraFinal}`;

    if (publicApiRoutes.has(chaveRota)) {
        if (
            req.method === "POST" &&
            ["/api/login", "/api/cadastro", "/api/recuperar-senha", "/api/alterar-senha"]
                .includes(pathSemBarraFinal)
        ) {
            return authRateLimit(req, res, next);
        }

        return next();
    }

    return autenticarToken(req, res, () => {
        const alunoIdInformado = req.body?.aluno_id;

        if (
            alunoIdInformado !== undefined &&
            Number(alunoIdInformado) !== Number(req.usuario.id)
        ) {
            return res.status(403).json({
                sucesso: false,
                erro: "Você não tem permissão para acessar dados de outro aluno."
            });
        }

        next();
    });
});

function validarDonoDoAluno(req, res, next, valorId) {
    const alunoId = Number(valorId);

    if (!Number.isInteger(alunoId) || alunoId <= 0) {
        return res.status(400).json({
            sucesso: false,
            erro: "Aluno inválido."
        });
    }

    if (
        !req.usuario ||
        alunoId !== Number(req.usuario.id)
    ) {
        return res.status(403).json({
            sucesso: false,
            erro: "Você não tem permissão para acessar dados de outro aluno."
        });
    }

    next();
}

app.param("alunoId", validarDonoDoAluno);
app.param("id", validarDonoDoAluno);

app.get("/api/config/public", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    return res.json({
        analyticsMeasurementId:
            process.env.GA_MEASUREMENT_ID || null,
        controllerName:
            LEGAL_CONTROLLER_NAME || "DADOS DO RESPONSÁVEL AINDA NÃO INFORMADOS",
        privacyContact:
            PRIVACY_CONTACT_EMAIL || "CONTATO DE PRIVACIDADE AINDA NÃO INFORMADO"
    });
});

app.get("/api/dados/exportar", autenticarToken, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const alunoId = Number(req.usuario.id);
    const consultas = {
        conta: `
            SELECT id, nome, email, created_at
            FROM alunos
            WHERE id = ?
        `,
        perfilCadastro: `
            SELECT aluno_id, data_nascimento, ano_escolar, materias,
                   atividades, area_interesse, profissao_desejada, objetivo
            FROM perfis_cadastro
            WHERE aluno_id = ?
        `,
        consentimentos: `
            SELECT finalidade, versao_politica, aceito_em
            FROM registros_consentimento
            WHERE aluno_id = ?
        `,
        resultadosVocacionais: `
            SELECT id, perfil_principal, codigo, pontuacoes, created_at
            FROM resultados
            WHERE aluno_id = ?
        `,
        respostasQuestionarios: `
            SELECT pergunta_id, resposta, created_at
            FROM respostas_teste
            WHERE aluno_id = ?
        `,
        curriculos: `
            SELECT id, titulo, modelo, cor, objetivo, sobre_mim, telefone,
                   cidade, linkedin, email, foto, created_at, updated_at
            FROM curriculos
            WHERE aluno_id = ?
        `,
        experiencias: `
            SELECT * FROM curriculo_experiencias
            WHERE curriculo_id IN (SELECT id FROM curriculos WHERE aluno_id = ?)
        `,
        formacoes: `
            SELECT * FROM curriculo_formacoes
            WHERE curriculo_id IN (SELECT id FROM curriculos WHERE aluno_id = ?)
        `,
        cursos: `
            SELECT * FROM curriculo_cursos
            WHERE curriculo_id IN (SELECT id FROM curriculos WHERE aluno_id = ?)
        `,
        habilidades: `
            SELECT * FROM curriculo_habilidades
            WHERE curriculo_id IN (SELECT id FROM curriculos WHERE aluno_id = ?)
        `,
        idiomas: `
            SELECT * FROM curriculo_idiomas
            WHERE curriculo_id IN (SELECT id FROM curriculos WHERE aluno_id = ?)
        `,
        projetos: `
            SELECT * FROM curriculo_projetos
            WHERE curriculo_id IN (SELECT id FROM curriculos WHERE aluno_id = ?)
        `
    };

    try {
        const dados = await Promise.all(
            Object.entries(consultas).map(([nome, sql]) =>
                new Promise((resolve, reject) => {
                    db.all(sql, [alunoId], (erro, linhas) => {
                        if (erro) return reject(erro);
                        resolve([nome, linhas]);
                    });
                })
            )
        );
        const exportacao = {
            versao: 1,
            exportadoEm: new Date().toISOString(),
            dados: Object.fromEntries(dados)
        };
        res.setHeader(
            "Content-Disposition",
            `attachment; filename="meu-futuro-dados-${alunoId}.json"`
        );
        return res.json(exportacao);
    } catch (erro) {
        console.error("Erro ao exportar dados da conta:", erro.message);
        return res.status(500).json({
            sucesso: false,
            erro: "Não foi possível exportar seus dados."
        });
    }
});

function validarOrigemConta(req, res, next) {
    const origem = req.get("origin");
    if (!origem) return next();

    if (
        !IS_PRODUCTION &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origem)
    ) {
        return next();
    }

    const origemEsperada = PUBLIC_BASE_URL
        ? new URL(PUBLIC_BASE_URL).origin
        : `${req.protocol}://${req.get("host")}`;

    if (origem !== origemEsperada) {
        return res.status(403).json({
            sucesso: false,
            erro: "Origem da solicitação não autorizada."
        });
    }

    return next();
}

const accountDeletionRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        sucesso: false,
        erro: "Muitas tentativas de exclusão. Aguarde antes de tentar novamente."
    }
});

app.delete(
    "/api/conta",
    accountDeletionRateLimit,
    autenticarToken,
    validarOrigemConta,
    async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const alunoId = Number(req.usuario.id);
    const senha = typeof req.body?.senha === "string" ? req.body.senha : "";
    const confirmacao = typeof req.body?.confirmacao === "string"
        ? req.body.confirmacao
        : "";

    if (!senha || confirmacao !== "EXCLUIR") {
        return res.status(400).json({
            sucesso: false,
            erro: "Informe sua senha e digite EXCLUIR para confirmar."
        });
    }

    try {
        const aluno = await new Promise((resolve, reject) => {
            db.get(
                "SELECT id, senha FROM alunos WHERE id = ?",
                [alunoId],
                (erro, linha) => erro ? reject(erro) : resolve(linha)
            );
        });

        if (!aluno) {
            return res.status(404).json({
                sucesso: false,
                erro: "Conta não encontrada."
            });
        }

        if (!await bcrypt.compare(senha, aluno.senha)) {
            return res.status(403).json({
                sucesso: false,
                erro: "Senha incorreta."
            });
        }

        const exclusoes = [
            ["DELETE FROM respostas_teste WHERE aluno_id = ?", [alunoId]],
            ["DELETE FROM resultados WHERE aluno_id = ?", [alunoId]],
            ["DELETE FROM curriculos WHERE aluno_id = ?", [alunoId]],
            ["DELETE FROM alunos WHERE id = ?", [alunoId]]
        ];

        db.run("BEGIN IMMEDIATE", (erroInicio) => {
            if (erroInicio) {
                console.error("Erro iniciando exclusão da conta:", erroInicio.message);
                return res.status(500).json({
                    sucesso: false,
                    erro: "Não foi possível excluir a conta."
                });
            }

            function executarExclusao(indice) {
                if (indice === exclusoes.length) {
                    return db.run("COMMIT", (erroCommit) => {
                        if (erroCommit) {
                            return db.run("ROLLBACK", () => {
                                console.error("Erro confirmando exclusão da conta:", erroCommit.message);
                                res.status(500).json({
                                    sucesso: false,
                                    erro: "Não foi possível excluir a conta."
                                });
                            });
                        }
                        res.clearCookie(SESSION_COOKIE, opcoesCookieSessao());
                        return res.json({ sucesso: true });
                    });
                }

                const [sql, parametros] = exclusoes[indice];
                db.run(sql, parametros, (erroExclusao) => {
                    if (erroExclusao) {
                        return db.run("ROLLBACK", () => {
                            console.error("Erro excluindo dados da conta:", erroExclusao.message);
                            res.status(500).json({
                                sucesso: false,
                                erro: "Não foi possível excluir a conta."
                            });
                        });
                    }
                    executarExclusao(indice + 1);
                });
            }

            executarExclusao(0);
        });
    } catch (erro) {
        console.error("Erro validando solicitação de exclusão:", erro.message);
        return res.status(500).json({
            sucesso: false,
            erro: "Não foi possível processar a solicitação de exclusão."
        });
    }
});

app.post("/api/logout", (req, res) => {
    const token = obterCookie(req, SESSION_COOKIE);

    function limparCookie() {
        res.clearCookie(SESSION_COOKIE, opcoesCookieSessao());
    }

    if (!JWT_SECRET_CONFIGURED || !token) {
        limparCookie();
        return res.json({ sucesso: true });
    }

    let usuario;
    try {
        usuario = jwt.verify(token, JWT_SECRET);
    } catch {
        limparCookie();
        return res.json({ sucesso: true });
    }

    if (!Number.isInteger(Number(usuario.id)) || Number(usuario.id) <= 0) {
        limparCookie();
        return res.json({ sucesso: true });
    }

   db.run(
    `
    INSERT INTO versoes_autenticacao (aluno_id, versao)
    VALUES (?, 1)
    ON CONFLICT(aluno_id)
    DO UPDATE SET versao = versoes_autenticacao.versao + 1
    `,
    [Number(usuario.id)],
    (erro) => {
        limparCookie();

        if (erro) {
            console.error(
                "Erro revogando a sessão no logout:",
                erro.message
            );
            return res.status(500).json({
                sucesso: false,
                erro: "Não foi possível encerrar a sessão no servidor."
            });
        }

        return res.json({ sucesso: true });
    }
);
});

// ============================================================
// CONFIGURAÇÃO DA INTELIGÊNCIA ARTIFICIAL
// ============================================================

let openai = null;

if (process.env.OPENROUTER_API_KEY) {

    openai = new OpenAI({
        apiKey: process.env.OPENROUTER_API_KEY,
        baseURL: "https://openrouter.ai/api/v1"
    });

    console.log(
        "✓ Inteligência artificial configurada via OpenRouter."
    );

} else {

    console.log(
        "⚠ OPENROUTER_API_KEY não encontrada."
    );

}

// ============================================================
// BANCO DE DADOS
// ============================================================

const db = createDatabase({
    provider: DATABASE_PROVIDER,
    databasePath: DB_PATH,
    databaseUrl: process.env.DATABASE_URL,
    ssl: !IS_PRODUCTION && process.env.DATABASE_SSL === "false"
        ? false
        : undefined
});

// ============================================================
// CRIAÇÃO DAS TABELAS
// ============================================================

db.serialize(() => {
    db.run(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // --------------------------------------------------------
    // ALUNOS
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS alunos (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            nome TEXT NOT NULL,

            email TEXT UNIQUE NOT NULL,

            senha TEXT NOT NULL,

            created_at DATETIME DEFAULT CURRENT_TIMESTAMP

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela alunos:",
                erro.message
            );

        }

    });

    db.run(`
        CREATE TABLE IF NOT EXISTS perfis_cadastro (
            aluno_id INTEGER PRIMARY KEY,
            data_nascimento TEXT NOT NULL DEFAULT '',
            ano_escolar TEXT NOT NULL DEFAULT '',
            materias TEXT NOT NULL DEFAULT '[]',
            atividades TEXT NOT NULL DEFAULT '[]',
            area_interesse TEXT NOT NULL DEFAULT '',
            profissao_desejada TEXT NOT NULL DEFAULT '',
            objetivo TEXT NOT NULL DEFAULT '',
            FOREIGN KEY (aluno_id)
                REFERENCES alunos(id)
                ON DELETE CASCADE
        )
    `, (erro) => {
        if (erro) {
            console.error(
                "Erro criando tabela de dados de cadastro:",
                erro.message
            );
        }
    });

    db.run(`
        CREATE TABLE IF NOT EXISTS versoes_autenticacao (
            aluno_id INTEGER PRIMARY KEY,
            versao INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (aluno_id)
                REFERENCES alunos(id)
                ON DELETE CASCADE
        )
    `, (erro) => {
        if (erro) {
            console.error(
                "Erro criando tabela de versões de autenticação:",
                erro.message
            );
        }
    });

    db.run(`
        CREATE TABLE IF NOT EXISTS tokens_redefinicao_senha (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            aluno_id INTEGER NOT NULL,
            token_hash TEXT UNIQUE NOT NULL,
            expires_at DATETIME NOT NULL,
            used_at DATETIME,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (aluno_id)
                REFERENCES alunos(id)
                ON DELETE CASCADE
        )
    `, (erro) => {
        if (erro) {
            console.error(
                "Erro criando tabela de redefinição de senha:",
                erro.message
            );
        }
    });

    db.run(`
        CREATE TABLE IF NOT EXISTS registros_consentimento (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            aluno_id INTEGER NOT NULL,
            finalidade TEXT NOT NULL,
            versao_politica TEXT NOT NULL,
            aceito_em DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (aluno_id, finalidade, versao_politica),
            FOREIGN KEY (aluno_id)
                REFERENCES alunos(id)
                ON DELETE CASCADE
        )
    `, (erro) => {
        if (erro) {
            console.error(
                "Erro criando tabela de consentimentos:",
                erro.message
            );
        }
    });

    db.run(`
        CREATE INDEX IF NOT EXISTS idx_tokens_redefinicao_aluno
        ON tokens_redefinicao_senha(aluno_id, used_at, expires_at)
    `, (erro) => {
        if (erro) {
            console.error(
                "Erro criando índice dos tokens de redefinição:",
                erro.message
            );
        }
    });

    // --------------------------------------------------------
    // PERGUNTAS DO TESTE VOCACIONAL
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS perguntas (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            pergunta TEXT NOT NULL,

            alternativas TEXT NOT NULL

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela perguntas:",
                erro.message
            );

        }

    });

    // --------------------------------------------------------
    // RESULTADOS
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS resultados (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            aluno_id INTEGER NOT NULL,

            perfil_principal TEXT,

            codigo TEXT,

            pontuacoes TEXT,

            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,

            FOREIGN KEY (aluno_id)
                REFERENCES alunos(id)

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela resultados:",
                erro.message
            );

        }

    });

    // --------------------------------------------------------
    // RESPOSTAS
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS respostas_teste (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            aluno_id INTEGER NOT NULL,

            resultado_id INTEGER,

            pergunta_id INTEGER NOT NULL,

            resposta TEXT NOT NULL,

            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,

            FOREIGN KEY (aluno_id)
                REFERENCES alunos(id),

            FOREIGN KEY (resultado_id)
                REFERENCES resultados(id),

            FOREIGN KEY (pergunta_id)
                REFERENCES perguntas(id)

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela respostas_teste:",
                erro.message
            );

        }

    });

    // ========================================================
    // NOVO MÓDULO - CURRÍCULO
    // ========================================================

    // --------------------------------------------------------
    // CURRÍCULO PRINCIPAL
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS curriculos (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            aluno_id INTEGER NOT NULL,

            titulo TEXT DEFAULT 'Meu Currículo',

            modelo TEXT DEFAULT 'moderno',

            cor TEXT DEFAULT '#2563eb',

            objetivo TEXT DEFAULT '',

            sobre_mim TEXT DEFAULT '',

            telefone TEXT DEFAULT '',

            cidade TEXT DEFAULT '',

            linkedin TEXT DEFAULT '',

            email TEXT DEFAULT '',

            foto TEXT DEFAULT '',

            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,

            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,

            FOREIGN KEY (aluno_id)
                REFERENCES alunos(id)

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela curriculos:",
                erro.message
            );

        }

    });

    // --------------------------------------------------------
    // EXPERIÊNCIAS
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS curriculo_experiencias (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            curriculo_id INTEGER NOT NULL,

            cargo TEXT NOT NULL,

            empresa TEXT DEFAULT '',

            inicio TEXT DEFAULT '',

            fim TEXT DEFAULT '',

            descricao TEXT DEFAULT '',

            ordem INTEGER DEFAULT 0,

            FOREIGN KEY (curriculo_id)
                REFERENCES curriculos(id)
                ON DELETE CASCADE

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela curriculo_experiencias:",
                erro.message
            );

        }

    });

    // --------------------------------------------------------
    // FORMAÇÕES
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS curriculo_formacoes (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            curriculo_id INTEGER NOT NULL,

            curso TEXT NOT NULL,

            instituicao TEXT DEFAULT '',

            inicio TEXT DEFAULT '',

            fim TEXT DEFAULT '',

            descricao TEXT DEFAULT '',

            ordem INTEGER DEFAULT 0,

            FOREIGN KEY (curriculo_id)
                REFERENCES curriculos(id)
                ON DELETE CASCADE

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela curriculo_formacoes:",
                erro.message
            );

        }

    });

    // --------------------------------------------------------
    // CURSOS
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS curriculo_cursos (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            curriculo_id INTEGER NOT NULL,

            nome TEXT NOT NULL,

            instituicao TEXT DEFAULT '',

            ano TEXT DEFAULT '',

            descricao TEXT DEFAULT '',

            ordem INTEGER DEFAULT 0,

            FOREIGN KEY (curriculo_id)
                REFERENCES curriculos(id)
                ON DELETE CASCADE

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela curriculo_cursos:",
                erro.message
            );

        }

    });

    // --------------------------------------------------------
    // HABILIDADES
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS curriculo_habilidades (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            curriculo_id INTEGER NOT NULL,

            nome TEXT NOT NULL,

            nivel INTEGER DEFAULT 3,

            ordem INTEGER DEFAULT 0,

            FOREIGN KEY (curriculo_id)
                REFERENCES curriculos(id)
                ON DELETE CASCADE

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela curriculo_habilidades:",
                erro.message
            );

        }

    });

    // --------------------------------------------------------
    // IDIOMAS
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS curriculo_idiomas (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            curriculo_id INTEGER NOT NULL,

            idioma TEXT NOT NULL,

            nivel TEXT DEFAULT '',

            ordem INTEGER DEFAULT 0,

            FOREIGN KEY (curriculo_id)
                REFERENCES curriculos(id)
                ON DELETE CASCADE

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela curriculo_idiomas:",
                erro.message
            );

        }

    });

    // --------------------------------------------------------
    // PROJETOS
    // --------------------------------------------------------

    db.run(`
        CREATE TABLE IF NOT EXISTS curriculo_projetos (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            curriculo_id INTEGER NOT NULL,

            nome TEXT NOT NULL,

            descricao TEXT DEFAULT '',

            link TEXT DEFAULT '',

            ordem INTEGER DEFAULT 0,

            FOREIGN KEY (curriculo_id)
                REFERENCES curriculos(id)
                ON DELETE CASCADE

        )
    `, (erro) => {

        if (erro) {

            console.error(
                "Erro criando tabela curriculo_projetos:",
                erro.message
            );

        }

    });

    db.run(`
        INSERT INTO schema_migrations (version, applied_at)
        VALUES (1, CURRENT_TIMESTAMP)
        ON CONFLICT(version) DO NOTHING
    `);
});

const DATABASE_TABLES = [
    "alunos",
    "perfis_cadastro",
    "versoes_autenticacao",
    "tokens_redefinicao_senha",
    "registros_consentimento",
    "perguntas",
    "resultados",
    "respostas_teste",
    "curriculos",
    "curriculo_experiencias",
    "curriculo_formacoes",
    "curriculo_cursos",
    "curriculo_habilidades",
    "curriculo_idiomas",
    "curriculo_projetos"
];

const databaseReady = db.waitForIdle()
    .then(async () => {
        const applied = await db.getAsync(
            "SELECT MAX(version) AS version FROM schema_migrations"
        );
        if (Number(applied && applied.version) !== 1) {
            throw new Error("A migração de esquema inicial não foi aplicada.");
        }

        for (const table of DATABASE_TABLES) {
            await db.getAsync(`SELECT 1 FROM ${table} LIMIT 0`);
        }
        await inserirPerguntasPadrao();
    });

// ============================================================
// PERGUNTAS PADRÃO
// ============================================================

function inserirPerguntasPadrao() {
    return new Promise((resolve, reject) => db.get(
        `SELECT COUNT(*) AS total FROM perguntas`,
        [],
        async (erro, resultado) => {

            if (erro) {
                return reject(erro);
            }

            if (resultado.total > 0) {
                return resolve();
            }

            const perguntas = [

                {
                    pergunta:
                        "Quando você pensa em uma profissão, qual atividade mais desperta seu interesse?",

                    alternativas: [

                        {
                            letra: "R",
                            titulo: "Construir e fazer",
                            descricao:
                                "Gosto de colocar a mão na massa, utilizar ferramentas e resolver problemas práticos."
                        },

                        {
                            letra: "I",
                            titulo: "Investigar e descobrir",
                            descricao:
                                "Gosto de pesquisar, analisar informações e descobrir como as coisas funcionam."
                        },

                        {
                            letra: "A",
                            titulo: "Criar e imaginar",
                            descricao:
                                "Gosto de criar ideias, imagens, projetos, histórias e soluções diferentes."
                        },

                        {
                            letra: "S",
                            titulo: "Ajudar e ensinar",
                            descricao:
                                "Gosto de trabalhar com pessoas, orientar, ensinar e ajudar."
                        },

                        {
                            letra: "E",
                            titulo: "Liderar e empreender",
                            descricao:
                                "Gosto de tomar decisões, liderar pessoas e desenvolver projetos."
                        },

                        {
                            letra: "C",
                            titulo: "Organizar e planejar",
                            descricao:
                                "Gosto de organizar informações, planejar tarefas e trabalhar com processos."
                        }

                    ]
                },

                {
                    pergunta:
                        "Qual dessas atividades você faria com mais prazer?",

                    alternativas: [

                        {
                            letra: "R",
                            titulo: "Montar ou consertar algo",
                            descricao:
                                "Resolver um problema utilizando ferramentas e materiais."
                        },

                        {
                            letra: "I",
                            titulo: "Pesquisar um assunto",
                            descricao:
                                "Investigar informações para encontrar uma resposta."
                        },

                        {
                            letra: "A",
                            titulo: "Criar algo novo",
                            descricao:
                                "Desenvolver uma ideia, desenho, vídeo ou projeto criativo."
                        },

                        {
                            letra: "S",
                            titulo: "Ajudar alguém",
                            descricao:
                                "Conversar, orientar ou ensinar uma pessoa."
                        },

                        {
                            letra: "E",
                            titulo: "Organizar um projeto",
                            descricao:
                                "Liderar uma equipe e buscar resultados."
                        },

                        {
                            letra: "C",
                            titulo: "Organizar documentos",
                            descricao:
                                "Colocar informações em ordem e manter tudo organizado."
                        }

                    ]
                },

                {
                    pergunta:
                        "Em um trabalho em grupo, qual papel combina mais com você?",

                    alternativas: [

                        {
                            letra: "R",
                            titulo: "Executar",
                            descricao:
                                "Prefiro transformar as ideias em algo concreto."
                        },

                        {
                            letra: "I",
                            titulo: "Analisar",
                            descricao:
                                "Prefiro pesquisar e encontrar a melhor solução."
                        },

                        {
                            letra: "A",
                            titulo: "Criar",
                            descricao:
                                "Prefiro contribuir com ideias criativas."
                        },

                        {
                            letra: "S",
                            titulo: "Ajudar",
                            descricao:
                                "Prefiro colaborar e ajudar os integrantes."
                        },

                        {
                            letra: "E",
                            titulo: "Liderar",
                            descricao:
                                "Prefiro organizar a equipe e tomar decisões."
                        },

                        {
                            letra: "C",
                            titulo: "Organizar",
                            descricao:
                                "Prefiro cuidar dos detalhes e do planejamento."
                        }

                    ]
                },

                {
                    pergunta:
                        "Qual ambiente de trabalho parece mais interessante?",

                    alternativas: [

                        {
                            letra: "R",
                            titulo: "Laboratório técnico ou oficina",
                            descricao:
                                "Um ambiente onde posso trabalhar com equipamentos e objetos."
                        },

                        {
                            letra: "I",
                            titulo: "Laboratório ou centro de pesquisa",
                            descricao:
                                "Um ambiente voltado para investigação e conhecimento."
                        },

                        {
                            letra: "A",
                            titulo: "Estúdio ou agência",
                            descricao:
                                "Um ambiente criativo para desenvolver ideias."
                        },

                        {
                            letra: "S",
                            titulo: "Escola ou espaço social",
                            descricao:
                                "Um ambiente onde posso interagir e ajudar pessoas."
                        },

                        {
                            letra: "E",
                            titulo: "Empresa ou startup",
                            descricao:
                                "Um ambiente dinâmico com desafios e oportunidades."
                        },

                        {
                            letra: "C",
                            titulo: "Escritório organizado",
                            descricao:
                                "Um ambiente estruturado e organizado."
                        }

                    ]
                },

                {
                    pergunta:
                        "Quando aparece um problema difícil, o que você costuma fazer?",

                    alternativas: [

                        {
                            letra: "R",
                            titulo: "Testar na prática",
                            descricao:
                                "Tento diferentes maneiras de resolver o problema."
                        },

                        {
                            letra: "I",
                            titulo: "Pesquisar",
                            descricao:
                                "Procuro informações para entender o problema."
                        },

                        {
                            letra: "A",
                            titulo: "Pensar em alternativas",
                            descricao:
                                "Busco uma solução diferente e criativa."
                        },

                        {
                            letra: "S",
                            titulo: "Conversar com alguém",
                            descricao:
                                "Procuro ouvir outras pessoas e construir uma solução."
                        },

                        {
                            letra: "E",
                            titulo: "Tomar iniciativa",
                            descricao:
                                "Assumo a responsabilidade e busco resolver."
                        },

                        {
                            letra: "C",
                            titulo: "Organizar as informações",
                            descricao:
                                "Divido o problema em etapas e sigo um planejamento."
                        }

                    ]
                },

                {
                    pergunta:
                        "Qual dessas áreas chama mais sua atenção?",

                    alternativas: [

                        {
                            letra: "R",
                            titulo: "Tecnologia e engenharia",
                            descricao:
                                "Computadores, máquinas, construção e tecnologia."
                        },

                        {
                            letra: "I",
                            titulo: "Ciência e pesquisa",
                            descricao:
                                "Ciência, saúde, investigação e descobertas."
                        },

                        {
                            letra: "A",
                            titulo: "Artes e comunicação",
                            descricao:
                                "Design, publicidade, audiovisual e criatividade."
                        },

                        {
                            letra: "S",
                            titulo: "Educação e pessoas",
                            descricao:
                                "Ensino, psicologia, assistência e relacionamento."
                        },

                        {
                            letra: "E",
                            titulo: "Negócios",
                            descricao:
                                "Empreendedorismo, administração e liderança."
                        },

                        {
                            letra: "C",
                            titulo: "Gestão e organização",
                            descricao:
                                "Finanças, administração, processos e planejamento."
                        }

                    ]
                }

            ];

            try {
                await db.transaction(async () => {
                    for (const item of perguntas) {
                        await db.runAsync(
                            `
                            INSERT INTO perguntas
                                (pergunta, alternativas)
                            VALUES (?, ?)
                            `,
                            [
                                item.pergunta,
                                JSON.stringify(item.alternativas)
                            ]
                        );
                    }
                });
                console.log("Perguntas padrão inseridas no banco.");
                resolve();
            } catch (erroInsercao) {
                reject(erroInsercao);
            }

        }
    ));

}

// ============================================================
// ROTA PRINCIPAL
// ============================================================

app.get("/", (req, res) => {

    res.sendFile(
        path.join(
            FRONTEND_DIR,
            "index.html"
        )
    );

});

// ============================================================
// ARQUIVOS DO FRONTEND
// ============================================================

app.use(
    "/aluno",
    express.static(FRONTEND_DIR)
);

app.use(
    express.static(FRONTEND_DIR)
);

// ============================================================
// LOGIN
// ============================================================

app.post("/api/login", (req, res) => {

    if (!JWT_SECRET_CONFIGURED) {
        return res.status(503).json({
            sucesso: false,
            erro: AUTH_CONFIGURATION_ERROR
        });
    }

    const email = String(req.body.email || "")
        .trim()
        .toLowerCase();

    const senha = String(req.body.senha || "");

    if (!email || !senha) {

        return res.status(400).json({
            erro: "Informe email e senha."
        });

    }

    db.get(
        `
        SELECT
            id,
            nome,
            email,
            senha,
            COALESCE(
                (
                    SELECT versao
                    FROM versoes_autenticacao
                    WHERE aluno_id = alunos.id
                ),
                0
            ) AS versao
        FROM alunos
        WHERE LOWER(email) = ?
        `,
        [email],
        async (erro, aluno) => {

            if (erro) {

                console.error(
                    "Erro no login:",
                    erro.message
                );

                return res.status(500).json({
                    erro: "Erro ao realizar login."
                });

            }

            if (!aluno) {

                return res.status(401).json({
                    erro: "Email ou senha incorretos."
                });

            }

            try {

                const senhaCorreta =
                    await bcrypt.compare(
                        senha,
                        aluno.senha
                    );

                if (!senhaCorreta) {

                    return res.status(401).json({
                        erro: "Email ou senha incorretos."
                    });

                }

                const token = jwt.sign(
                    {
                        id: aluno.id,
                        email: aluno.email,
                        ver: Number(aluno.versao)
                    },
                    JWT_SECRET,
                    {
                        expiresIn: "7d"
                    }
                );

                res.cookie(
                    SESSION_COOKIE,
                    token,
                    opcoesCookieSessao()
                );

                return res.json({

                    sucesso: true,

                    aluno: {

                        id: aluno.id,

                        nome: aluno.nome,

                        email: aluno.email

                    }

                });

            } catch (erroSenha) {

                console.error(
                    "Erro verificando senha:",
                    erroSenha.message
                );

                return res.status(500).json({
                    erro: "Erro ao realizar login."
                });

            }

        }
    );

});

// ============================================================
// RECUPERAR SENHA
// ============================================================

const mensagemRecuperacao =
    "Se o e-mail estiver cadastrado, enviaremos um link para redefinir a senha.";

app.post("/api/recuperar-senha", async (req, res) => {

    const email = String(req.body?.email || "")
        .trim()
        .toLowerCase();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({
            erro: "Informe um e-mail válido."
        });
    }

    if (!EMAIL_TRANSPORT || !process.env.PUBLIC_BASE_URL) {
        console.error(
            "Recuperação de senha indisponível: SMTP ou PUBLIC_BASE_URL não configurado."
        );
        return res.status(503).json({
            sucesso: false,
            erro: "A recuperação de senha está temporariamente indisponível."
        });
    }

    try {
        await EMAIL_TRANSPORT.verify();
    } catch (erro) {
        console.error(
            "SMTP indisponível para recuperação de senha:",
            erro.message
        );
        return res.status(503).json({
            sucesso: false,
            erro: "A recuperação de senha está temporariamente indisponível."
        });
    }

    db.get(
        "SELECT id, email FROM alunos WHERE LOWER(email) = ?",
        [email],
        async (erro, aluno) => {
            if (erro) {
                console.error(
                    "Erro verificando solicitação de recuperação:",
                    erro.message
                );
                return res.status(500).json({
                    sucesso: false,
                    erro: "Não foi possível processar a solicitação."
                });
            }

            if (!aluno) {
                return res.status(202).json({
                    sucesso: true,
                    mensagem: mensagemRecuperacao
                });
            }

            const token =
                crypto.randomBytes(32).toString("hex");
            const tokenHash =
                crypto.createHash("sha256")
                    .update(token)
                    .digest("hex");

            db.run(
                `
                UPDATE tokens_redefinicao_senha
                SET used_at = CURRENT_TIMESTAMP
                WHERE aluno_id = ? AND used_at IS NULL
                `,
                [aluno.id],
                (erroRevogando) => {
                    if (erroRevogando) {
                        console.error(
                            "Erro invalidando links anteriores:",
                            erroRevogando.message
                        );
                        return res.status(500).json({
                            sucesso: false,
                            erro: "Não foi possível processar a solicitação."
                        });
                    }

                    db.run(
                        `
                        INSERT INTO tokens_redefinicao_senha
                            (aluno_id, token_hash, expires_at)
                        VALUES (?, ?, datetime('now', '+30 minutes'))
                        `,
                        [aluno.id, tokenHash],
                        async (erroToken) => {
                            if (erroToken) {
                                console.error(
                                    "Erro criando token de redefinição:",
                                    erroToken.message
                                );
                                return res.status(500).json({
                                    sucesso: false,
                                    erro: "Não foi possível processar a solicitação."
                                });
                            }

                            try {
                                const link = new URL(
                                    "/nova-senha.html",
                                    process.env.PUBLIC_BASE_URL
                                );
                                link.hash = `token=${token}`;

                                await EMAIL_TRANSPORT.sendMail({
                                    from: process.env.SMTP_FROM,
                                    to: aluno.email,
                                    subject: "Redefinição da senha do Meu Futuro",
                                    text:
                                        "Recebemos um pedido para redefinir a senha da sua conta. " +
                                        `Use este link em até 30 minutos: ${link.toString()}\n\n` +
                                        "Se você não pediu essa alteração, ignore esta mensagem.",
                                    html:
                                        "<p>Recebemos um pedido para redefinir a senha da sua conta.</p>" +
                                        `<p><a href="${link.toString()}">Criar nova senha</a></p>` +
                                        "<p>O link expira em 30 minutos. Se você não pediu essa alteração, ignore esta mensagem.</p>"
                                });

                                return res.status(202).json({
                                    sucesso: true,
                                    mensagem: mensagemRecuperacao
                                });
                            } catch (erroEmail) {
                                console.error(
                                    "Erro enviando link de redefinição:",
                                    erroEmail.message
                                );
                                db.run(
                                    `
                                    UPDATE tokens_redefinicao_senha
                                    SET used_at = CURRENT_TIMESTAMP
                                    WHERE token_hash = ?
                                    `,
                                    [tokenHash],
                                    (erroRevogacao) => {
                                        if (erroRevogacao) {
                                            console.error(
                                                "Erro invalidando token não enviado:",
                                                erroRevogacao.message
                                            );
                                        }
                                    }
                                );
                                return res.status(503).json({
                                    sucesso: false,
                                    erro: "Não foi possível enviar o link. Tente novamente mais tarde."
                                });
                            }
                        }
                    );
                }
            );
        }
    );

});

// ============================================================
// ALTERAR SENHA COM TOKEN DE USO ÚNICO
// ============================================================

app.post("/api/alterar-senha", async (req, res) => {

    const token = String(req.body?.token || "");
    const novaSenha = String(req.body?.novaSenha || "");

    if (!/^[a-f0-9]{64}$/i.test(token)) {
        return res.status(400).json({
            sucesso: false,
            erro: "O link de redefinição é inválido ou expirou."
        });
    }

    const senhaCaracteres =
        Array.from(novaSenha).length;

    if (senhaCaracteres < 8) {
        return res.status(400).json({
            sucesso: false,
            erro: "Sua senha precisa ter pelo menos 8 caracteres. Tente criar uma senha um pouco maior."
        });
    }

    if (Buffer.byteLength(novaSenha, "utf8") > 72) {
        return res.status(400).json({
            sucesso: false,
            erro: "Essa senha é longa demais. Escolha uma senha mais curta."
        });
    }

    const tokenHash =
        crypto.createHash("sha256")
            .update(token)
            .digest("hex");

    try {
        const senhaHash =
            await bcrypt.hash(novaSenha, 12);

        db.get(
            `
            SELECT aluno_id
            FROM tokens_redefinicao_senha
            WHERE token_hash = ?
                AND used_at IS NULL
                AND expires_at > CURRENT_TIMESTAMP
            `,
            [tokenHash],
            (erroToken, registro) => {
                if (erroToken) {
                    console.error(
                        "Erro verificando token de redefinição:",
                        erroToken.message
                    );
                    return res.status(500).json({
                        sucesso: false,
                        erro: "Não foi possível alterar a senha."
                    });
                }

                if (!registro) {
                    return res.status(400).json({
                        sucesso: false,
                        erro: "O link de redefinição é inválido ou expirou."
                    });
                }

                db.serialize(() => {
                    db.run("BEGIN IMMEDIATE", (erroInicio) => {
                        if (erroInicio) {
                            console.error(
                                "Erro iniciando redefinição segura:",
                                erroInicio.message
                            );
                            return res.status(500).json({
                                sucesso: false,
                                erro: "Não foi possível alterar a senha."
                            });
                        }

                        db.run(
                            `
                            UPDATE tokens_redefinicao_senha
                            SET used_at = CURRENT_TIMESTAMP
                            WHERE token_hash = ?
                                AND used_at IS NULL
                                AND expires_at > CURRENT_TIMESTAMP
                            `,
                            [tokenHash],
                            function (erroConsumo) {
                                if (erroConsumo || this.changes !== 1) {
                                    return db.run("ROLLBACK", () => {
                                        if (erroConsumo) {
                                            console.error(
                                                "Erro consumindo token de redefinição:",
                                                erroConsumo.message
                                            );
                                        }
                                        return res.status(
                                            erroConsumo ? 500 : 400
                                        ).json({
                                            sucesso: false,
                                            erro: erroConsumo
                                                ? "Não foi possível alterar a senha."
                                                : "O link de redefinição é inválido ou expirou."
                                        });
                                    });
                                }

                                db.run(
                                    `
                                    INSERT INTO versoes_autenticacao
                                        (aluno_id, versao)
                                    VALUES (?, 1)
                                    ON CONFLICT(aluno_id)
                                    DO UPDATE SET versao = versao + 1
                                    `,
                                    [registro.aluno_id],
                                    (erroVersao) => {
                                        if (erroVersao) {
                                            return db.run("ROLLBACK", () => {
                                                console.error(
                                                    "Erro encerrando sessões anteriores:",
                                                    erroVersao.message
                                                );
                                                return res.status(500).json({
                                                    sucesso: false,
                                                    erro: "Não foi possível alterar a senha."
                                                });
                                            });
                                        }

                                        db.run(
                                            "UPDATE alunos SET senha = ? WHERE id = ?",
                                            [senhaHash, registro.aluno_id],
                                            function (erroSenha) {
                                                if (erroSenha || this.changes !== 1) {
                                                    return db.run("ROLLBACK", () => {
                                                        if (erroSenha) {
                                                            console.error(
                                                                "Erro gravando a nova senha:",
                                                                erroSenha.message
                                                            );
                                                        }
                                                        return res.status(
                                                            erroSenha ? 500 : 400
                                                        ).json({
                                                            sucesso: false,
                                                            erro: erroSenha
                                                                ? "Não foi possível alterar a senha."
                                                                : "O link de redefinição é inválido ou expirou."
                                                        });
                                                    });
                                                }

                                                db.run(
                                                    `
                                                    UPDATE tokens_redefinicao_senha
                                                    SET used_at = CURRENT_TIMESTAMP
                                                    WHERE aluno_id = ?
                                                        AND used_at IS NULL
                                                    `,
                                                    [registro.aluno_id],
                                                    (erroRevogacao) => {
                                                        if (erroRevogacao) {
                                                            return db.run("ROLLBACK", () => {
                                                                console.error(
                                                                    "Erro revogando tokens antigos:",
                                                                    erroRevogacao.message
                                                                );
                                                                return res.status(500).json({
                                                                    sucesso: false,
                                                                    erro: "Não foi possível alterar a senha."
                                                                });
                                                            });
                                                        }

                                                        db.run("COMMIT", (erroCommit) => {
                                                            if (erroCommit) {
                                                                return db.run("ROLLBACK", () => {
                                                                    console.error(
                                                                        "Erro confirmando redefinição:",
                                                                        erroCommit.message
                                                                    );
                                                                    return res.status(500).json({
                                                                        sucesso: false,
                                                                        erro: "Não foi possível alterar a senha."
                                                                    });
                                                                });
                                                            }

                                                            res.clearCookie(
                                                                SESSION_COOKIE,
                                                                opcoesCookieSessao()
                                                            );
                                                            return res.json({
                                                                sucesso: true,
                                                                mensagem: "Senha alterada. Entre novamente com a nova senha."
                                                            });
                                                        });
                                                    }
                                                );
                                            }
                                        );
                                    }
                                );
                            }
                        );
                    });
                });
            }
        );
    } catch (erro) {
        console.error(
            "Erro gerando o hash da nova senha:",
            erro.message
        );
        return res.status(500).json({
            sucesso: false,
            erro: "Não foi possível alterar a senha."
        });
    }

});

// ============================================================
// CADASTRO
// ============================================================

app.post("/api/cadastro", async (req, res) => {

    const nome = String(req.body.nome || "")
        .trim();

    const email = String(req.body.email || "")
        .trim()
        .toLowerCase();

    const senha = String(req.body.senha || "");
    const confirmarSenha = String(req.body.confirmarSenha || "");
    const dataNascimento = String(req.body.dataNascimento || "");
    const anoEscolar = String(req.body.anoEscolar || "");
    const areaInteresse = String(req.body.areaInteresse || "");
    const profissaoDesejada = String(req.body.profissao || "").trim();
    const objetivo = String(req.body.objetivo || "").trim();
    const materias = req.body.materias === undefined
        ? []
        : req.body.materias;
    const atividades = req.body.atividades === undefined
        ? []
        : req.body.atividades;
    const aceitouTermos =
        req.body.aceitouTermos === true;
    const reconheceuPrivacidade =
        req.body.reconheceuPrivacidade === true;
    const camposTextoValidos = [
        "dataNascimento",
        "anoEscolar",
        "areaInteresse",
        "profissao",
        "objetivo"
    ].every(campo =>
        req.body[campo] === undefined ||
        typeof req.body[campo] === "string"
    );

    if (
        !nome ||
        nome.length > 120 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        email.length > 254 ||
        !senha
    ) {

        return res.status(400).json({
            erro:
                "Informe um nome, e-mail válido e senha."
        });

    }

    if (Array.from(senha).length < 8) {
        return res.status(400).json({
            erro:
                "Sua senha precisa ter pelo menos 8 caracteres. Tente criar uma senha um pouco maior."
        });
    }

    if (Buffer.byteLength(senha, "utf8") > 72) {
        return res.status(400).json({
            erro:
                "Essa senha é longa demais. Escolha uma senha mais curta."
        });
    }

    if (senha !== confirmarSenha) {
        return res.status(400).json({
            erro: "As senhas não conferem. Confira os dois campos."
        });
    }

    if (!aceitouTermos || !reconheceuPrivacidade) {
        return res.status(400).json({
            erro: "Aceite os Termos de Uso e confirme a leitura do Aviso de Privacidade para continuar."
        });
    }

    const dataNascimentoObjeto = dataNascimento
        ? new Date(`${dataNascimento}T00:00:00.000Z`)
        : null;
    const dataNascimentoValida =
        /^\d{4}-\d{2}-\d{2}$/.test(dataNascimento) &&
        dataNascimentoObjeto &&
        Number.isFinite(dataNascimentoObjeto.getTime()) &&
        dataNascimentoObjeto.toISOString().slice(0, 10) === dataNascimento &&
        dataNascimento <= new Date().toISOString().slice(0, 10);
    const anosEscolares = new Set([
        "6",
        "7",
        "8",
        "9",
        "1EM",
        "2EM",
        "3EM"
    ]);
    const areasInteresse = new Set([
        "",
        "tecnologia",
        "engenharia",
        "saude",
        "educacao",
        "negocios",
        "direito",
        "artes",
        "ciencias"
    ]);
    const listaValida = valor =>
        Array.isArray(valor) &&
        valor.length <= 20 &&
        valor.every(item =>
            typeof item === "string" &&
            item.trim().length > 0 &&
            item.trim().length <= 100
        );

    if (
        !camposTextoValidos ||
        !dataNascimentoValida ||
        !anosEscolares.has(anoEscolar) ||
        !areasInteresse.has(areaInteresse) ||
        !listaValida(materias) ||
        materias.length === 0 ||
        !listaValida(atividades) ||
        atividades.length === 0 ||
        profissaoDesejada.length > 500 ||
        objetivo.length > 1000
    ) {
        return res.status(400).json({
            sucesso: false,
            erro: "Os dados de perfil enviados são inválidos."
        });
    }

    db.get(
        `
        SELECT id
        FROM alunos
        WHERE LOWER(email) = ?
        `,
        [email],
        async (erro, existente) => {

            if (erro) {

                console.error(
                    "Erro verificando cadastro:",
                    erro.message
                );

                return res.status(500).json({
                    erro:
                        "Erro verificando cadastro."
                });

            }

            if (existente) {

                return res.status(409).json({
                    erro:
                        "Este email já está cadastrado."
                });

            }

            try {

                const senhaHash =
                    await bcrypt.hash(
                        senha,
                        12
                    );

                db.run(
                    `
                    INSERT INTO alunos
                    (nome, email, senha)
                    VALUES (?, ?, ?)
                    `,
                    [
                        nome,
                        email,
                        senhaHash
                    ],
                    function (erro) {

                        if (erro) {

                            console.error(
                                "Erro ao cadastrar:",
                                erro.message
                            );

                            if (isUniqueConstraintError(erro)) {

                                return res.status(409).json({
                                    erro:
                                        "Este email já está cadastrado."
                                });

                            }

                            return res.status(500).json({
                                erro:
                                    "Não foi possível cadastrar."
                            });

                        }

                        const alunoId =
                            this.lastID;

                        db.run(
                            `
                            INSERT INTO perfis_cadastro (
                                aluno_id,
                                data_nascimento,
                                ano_escolar,
                                materias,
                                atividades,
                                area_interesse,
                                profissao_desejada,
                                objetivo
                            )
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                            `,
                            [
                                alunoId,
                                dataNascimento,
                                anoEscolar,
                                JSON.stringify(materias),
                                JSON.stringify(atividades),
                                areaInteresse,
                                profissaoDesejada,
                                objetivo
                            ],
                            (erroPerfil) => {
                                if (erroPerfil) {
                                    console.error(
                                        "Erro salvando dados de cadastro:",
                                        erroPerfil.message
                                    );
                                    return db.run(
                                        "DELETE FROM alunos WHERE id = ?",
                                        [alunoId],
                                        (erroRemocao) => {
                                            if (erroRemocao) {
                                                console.error(
                                                    "Erro removendo cadastro incompleto:",
                                                    erroRemocao.message
                                                );
                                            }
                                            return res.status(500).json({
                                                sucesso: false,
                                                erro: "Não foi possível salvar os dados do cadastro."
                                            });
                                        }
                                    );
                                }

                                db.run(
                                    `
                                    INSERT INTO registros_consentimento
                                        (aluno_id, finalidade, versao_politica)
                                    VALUES
                                        (?, 'terms-of-use', ?),
                                        (?, 'privacy-notice-acknowledgement', ?)
                                    `,
                                    [
                                        alunoId,
                                        TERMS_VERSION,
                                        alunoId,
                                        PRIVACY_VERSION
                                    ],
                                    (erroConsentimento) => {
                                        if (erroConsentimento) {
                                            console.error(
                                                "Erro registrando aceite de cadastro:",
                                                erroConsentimento.message
                                            );

                                            return db.run(
                                                "DELETE FROM alunos WHERE id = ?",
                                                [alunoId],
                                                (erroRemocao) => {
                                                    if (erroRemocao) {
                                                        console.error(
                                                            "Erro removendo cadastro sem registro de aceite:",
                                                            erroRemocao.message
                                                        );
                                                    }
                                                    return res.status(500).json({
                                                        sucesso: false,
                                                        erro: "Não foi possível registrar os aceites do cadastro."
                                                    });
                                                }
                                            );
                                        }

                                        return res.status(201).json({
                                            sucesso: true,
                                            aluno: {
                                                id: alunoId,
                                                nome,
                                                email
                                            }
                                        });
                                    }
                                );
                            }
                        );

                    }
                );

            } catch (erroSenha) {

                console.error(
                    "Erro gerando senha:",
                    erroSenha.message
                );

                return res.status(500).json({
                    erro:
                        "Não foi possível cadastrar."
                });

            }

        }
    );

});

// ============================================================
// TESTE VOCACIONAL
// PEGAR PERGUNTAS
// ============================================================

app.get(
    "/api/teste-vocacional/perguntas",
    (req, res) => {

        db.all(
            `
            SELECT
                id,
                pergunta,
                alternativas
            FROM perguntas
            ORDER BY id ASC
            `,
            [],
            (erro, perguntas) => {

                if (erro) {

                    console.error(
                        "Erro ao carregar perguntas:",
                        erro.message
                    );

                    return res.status(500).json({
                        erro:
                            "Erro ao carregar perguntas."
                    });

                }

                const resultado =
                    perguntas.map((item) => {

                        let alternativas = [];

                        try {

                            alternativas =
                                JSON.parse(
                                    item.alternativas
                                );

                        } catch (e) {

                            alternativas = [];

                        }

                        return {

                            id: item.id,

                            pergunta:
                                item.pergunta,

                            alternativas

                        };

                    });

                return res.json({
                    perguntas: resultado
                });

            }
        );

    }
);

// ============================================================
// PROCESSAR TESTE VOCACIONAL
// ============================================================

app.post(
    "/api/teste-vocacional",
    autenticarToken,
    (req, res) => {

        const alunoId = Number(
            req.body.aluno_id
        );

        const respostas =
            req.body.respostas;

        /*
        =====================================================
        VERIFICA SE O ALUNO DO TESTE É O USUÁRIO LOGADO
        =====================================================
        */

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                erro:
                    "Aluno não informado."
            });

        }

        if (
            alunoId !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para enviar o teste de outro aluno."
            });

        }

        /*
        =====================================================
        VALIDA RESPOSTAS
        =====================================================
        */

        if (
            !Array.isArray(respostas) ||
            respostas.length === 0
        ) {

            return res.status(400).json({
                erro:
                    "Nenhuma resposta foi enviada."
            });

        }

        /*
        =====================================================
        VERIFICA SE O ALUNO EXISTE
        =====================================================
        */

        db.get(
            `
            SELECT id
            FROM alunos
            WHERE id = ?
            `,
            [alunoId],
            (erroAluno, aluno) => {

                if (erroAluno) {

                    console.error(
                        "Erro verificando aluno:",
                        erroAluno.message
                    );

                    return res.status(500).json({
                        erro:
                            "Erro ao verificar aluno."
                    });

                }

                if (!aluno) {

                    return res.status(404).json({
                        erro:
                            "Aluno não encontrado."
                    });

                }

                /*
                =================================================
                NORMALIZA E VALIDA AS RESPOSTAS
                =================================================
                */

                const respostasValidas =
                    respostas
                        .map((item) => {

                            return {

                                pergunta_id:
                                    Number(
                                        item.pergunta_id
                                    ),

                                resposta:
                                    String(
                                        item.resposta || ""
                                    )
                                        .trim()
                                        .toUpperCase()

                            };

                        })
                        .filter((item) => {

                            return (

                                Number.isInteger(
                                    item.pergunta_id
                                ) &&

                                item.pergunta_id > 0 &&

                                [
                                    "R",
                                    "I",
                                    "A",
                                    "S",
                                    "E",
                                    "C"
                                ].includes(
                                    item.resposta
                                )

                            );

                        });

                if (
                    respostasValidas.length === 0
                ) {

                    return res.status(400).json({
                        erro:
                            "As respostas enviadas são inválidas."
                    });

                }

                /*
                =================================================
                CALCULA O RESULTADO
                =================================================
                */

                calcularResultado(
                    respostasValidas,
                    (erro, resultado) => {

                        if (erro) {

                            console.error(
                                erro.message || erro
                            );

                            return res.status(500).json({
                                erro:
                                    "Erro ao calcular resultado."
                            });

                        }

                        /*
                        =========================================
                        SALVA O RESULTADO
                        =========================================
                        */

                        db.run(
                            `
                            INSERT INTO resultados
                            (
                                aluno_id,
                                perfil_principal,
                                codigo,
                                pontuacoes
                            )
                            VALUES (?, ?, ?, ?)
                            `,
                            [
                                alunoId,

                                resultado.perfil_principal,

                                resultado.codigo,

                                JSON.stringify(
                                    resultado.pontuacoes
                                )

                            ],
                            function (erroResultado) {

                                if (erroResultado) {

                                    console.error(
                                        "Erro ao salvar resultado:",
                                        erroResultado.message
                                    );

                                    return res.status(500).json({
                                        erro:
                                            "Erro ao salvar resultado."
                                    });

                                }

                                const resultadoId =
                                    this.lastID;

                                /*
                                =================================
                                SALVA AS RESPOSTAS
                                =================================
                                */

                                salvarRespostas(
                                    alunoId,
                                    resultadoId,
                                    respostasValidas,
                                    (erroRespostas) => {

                                        if (erroRespostas) {

                                            console.error(
                                                "Erro ao salvar respostas:",
                                                erroRespostas.message ||
                                                erroRespostas
                                            );

                                            return res.status(500).json({
                                                erro:
                                                    "Resultado calculado, mas houve um erro ao salvar as respostas."
                                            });

                                        }

                                        return res.json({

                                            sucesso: true,

                                            resultado: {

                                                id:
                                                    resultadoId,

                                                ...resultado

                                            }

                                        });

                                    }
                                );

                            }
                        );

                    }
                );

            }
        );

    }
);

// ============================================================
// CALCULAR RESULTADO
// ============================================================

function calcularResultado(
    respostas,
    callback
) {

    const pontuacoes = {

        R: 0,
        I: 0,
        A: 0,
        S: 0,
        E: 0,
        C: 0

    };

    respostas.forEach((item) => {

        const resposta =
            String(
                item.resposta || ""
            )
                .trim()
                .toUpperCase();

        if (
            Object.prototype.hasOwnProperty.call(
                pontuacoes,
                resposta
            )
        ) {

            pontuacoes[resposta]++;

        }

    });

    const total =
        Object.values(pontuacoes)
            .reduce(
                (soma, valor) =>
                    soma + valor,
                0
            );

    if (total > 0) {

        Object.keys(pontuacoes)
            .forEach((perfil) => {

                pontuacoes[perfil] =
                    Math.round(
                        (
                            pontuacoes[perfil] /
                            total
                        ) * 100
                    );

            });

    }

    const perfis =
        Object.entries(pontuacoes)
            .sort((a, b) => {

                if (b[1] !== a[1]) {

                    return b[1] - a[1];

                }

                return a[0].localeCompare(
                    b[0]
                );

            });

    const principal =
        perfis[0]
            ? perfis[0][0]
            : "I";

    const codigo =
        perfis
            .slice(0, 3)
            .map(([perfil]) => perfil)
            .join("");

    callback(
        null,
        {

            perfil_principal:
                principal,

            codigo:
                codigo || principal,

            pontuacoes

        }
    );

}

// ============================================================
// SALVAR RESPOSTAS
// ============================================================

function salvarRespostas(
    alunoId,
    resultadoId,
    respostas,
    callback
) {

    db.serialize(() => {

        db.run(
            "BEGIN TRANSACTION",
            (erroInicio) => {

                if (erroInicio) {

                    return callback(
                        erroInicio
                    );

                }

                const stmt =
                    db.prepare(`
                        INSERT INTO respostas_teste
                        (
                            aluno_id,
                            resultado_id,
                            pergunta_id,
                            resposta
                        )
                        VALUES (?, ?, ?, ?)
                    `);

                let erroEncontrado =
                    null;

                respostas.forEach((item) => {

                    stmt.run(
                        [
                            alunoId,

                            resultadoId,

                            item.pergunta_id,

                            item.resposta

                        ],
                        (erro) => {

                            if (
                                erro &&
                                !erroEncontrado
                            ) {

                                erroEncontrado =
                                    erro;

                            }

                        }
                    );

                });

                stmt.finalize(
                    (erroFinalize) => {

                        if (
                            erroFinalize &&
                            !erroEncontrado
                        ) {

                            erroEncontrado =
                                erroFinalize;

                        }

                        if (erroEncontrado) {

                            return db.run(
                                "ROLLBACK",
                                () => {

                                    callback(
                                        erroEncontrado
                                    );

                                }
                            );

                        }

                        db.run(
                            "COMMIT",
                            (erroCommit) => {

                                callback(
                                    erroCommit ||
                                    null
                                );

                            }
                        );

                    }
                );

            }
        );

    });

}

// ============================================================
// PEGAR ÚLTIMO RESULTADO DO ALUNO
// ============================================================

app.get(
    "/api/teste-vocacional/resultado/:alunoId",
    autenticarToken,
    (req, res) => {

        const alunoId = Number(
            req.params.alunoId
        );

        /*
        =====================================================
        VALIDA O ID DO ALUNO
        =====================================================
        */

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                erro:
                    "Aluno inválido."
            });

        }

        /*
        =====================================================
        VERIFICA SE O ALUNO LOGADO É O DONO DO RESULTADO
        =====================================================
        */

        if (
            alunoId !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para acessar este resultado."
            });

        }

        /*
        =====================================================
        BUSCA O ÚLTIMO RESULTADO
        =====================================================
        */

        db.get(
            `
            SELECT
                id,
                aluno_id,
                perfil_principal,
                codigo,
                pontuacoes
            FROM resultados
            WHERE aluno_id = ?
            ORDER BY id DESC
            LIMIT 1
            `,
            [alunoId],
            (erro, resultado) => {

                if (erro) {

                    console.error(
                        "Erro ao buscar resultado:",
                        erro.message
                    );

                    return res.status(500).json({
                        erro:
                            "Erro ao buscar resultado."
                    });

                }

                if (!resultado) {

                    return res.status(404).json({
                        erro:
                            "Nenhum resultado encontrado."
                    });

                }

                /*
                =================================================
                CONVERTE AS PONTUAÇÕES
                =================================================
                */

                let pontuacoes = {};

                try {

                    pontuacoes =
                        JSON.parse(
                            resultado.pontuacoes ||
                            "{}"
                        );

                } catch (e) {

                    pontuacoes = {};

                }

                /*
                =================================================
                RETORNA O RESULTADO
                =================================================
                */

                return res.json({

                    resultado: {

                        id:
                            resultado.id,

                        aluno_id:
                            resultado.aluno_id,

                        perfil_principal:
                            resultado.perfil_principal,

                        codigo:
                            resultado.codigo,

                        pontuacoes,

                        created_at:
                            resultado.created_at

                    }

                });

            }
        );

    }
);

// ============================================================
// DASHBOARD DO ALUNO
// ============================================================

function formatarPerfilCadastro(aluno) {
    function lerLista(valor, campo) {
        if (!valor) {
            return [];
        }

        try {
            const lista = JSON.parse(valor);
            return Array.isArray(lista) ? lista : [];
        } catch (erro) {
            console.error(
                `Erro interpretando ${campo} do cadastro:`,
                erro.message
            );
            return [];
        }
    }

    const dataNascimento = aluno.data_nascimento || "";
    let idade = null;

    if (dataNascimento) {
        const nascimento = new Date(`${dataNascimento}T00:00:00.000Z`);
        const hoje = new Date();
        idade = hoje.getUTCFullYear() - nascimento.getUTCFullYear();

        if (
            hoje.getUTCMonth() < nascimento.getUTCMonth() ||
            (
                hoje.getUTCMonth() === nascimento.getUTCMonth() &&
                hoje.getUTCDate() < nascimento.getUTCDate()
            )
        ) {
            idade--;
        }
    }

    return {
        ...aluno,
        data_nascimento: dataNascimento,
        idade,
        ano_escolar: aluno.ano_escolar || "",
        materias: lerLista(aluno.materias, "matérias"),
        atividades: lerLista(aluno.atividades, "atividades"),
        area_interesse: aluno.area_interesse || "",
        profissao_desejada: aluno.profissao_desejada || "",
        objetivo: aluno.objetivo || ""
    };
}

app.get(
    "/api/aluno/:id",
    autenticarToken,
    (req, res) => {

        if (
            Number(req.params.id) !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para acessar este perfil."
            });

        }

        const alunoId = Number(
            req.params.id
        );

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                erro:
                    "Aluno inválido."
            });

        }

        db.get(
            `
            SELECT
                a.id,
                a.nome,
                a.email,
                a.created_at,
                pc.data_nascimento,
                pc.ano_escolar,
                pc.materias,
                pc.atividades,
                pc.area_interesse,
                pc.profissao_desejada,
                pc.objetivo
            FROM alunos a
            LEFT JOIN perfis_cadastro pc ON pc.aluno_id = a.id
            WHERE a.id = ?
            `,
            [alunoId],
            (erro, aluno) => {

                if (erro) {

                    console.error(
                        "Erro ao buscar aluno:",
                        erro.message
                    );

                    return res.status(500).json({
                        erro:
                            "Erro ao buscar aluno."
                    });

                }

                if (!aluno) {

                    return res.status(404).json({
                        erro:
                            "Aluno não encontrado."
                    });

                }

                return res.json({
                    aluno: formatarPerfilCadastro(aluno)
                });

            }
        );

    }
);
// ============================================================
// API DO PERFIL DO ALUNO
// ============================================================

app.get(
    "/api/perfil/:alunoId",
    autenticarToken,
    (req, res) => {

        if (
            Number(req.params.alunoId) !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para acessar este perfil."
            });

        }



        const alunoId = Number(
            req.params.alunoId
        );

        // ==========================================
        // VALIDAR ID DO ALUNO
        // ==========================================

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                erro: "Aluno inválido."
            });
        }

        // ==========================================
        // VERIFICAR SE O ALUNO É O DONO DA CONTA
        // ==========================================

        if (
            Number(req.usuario.id) !== alunoId
        ) {

            return res.status(403).json({
                erro:
                    "Você não tem permissão para acessar este perfil."
            });
        }

        // ==========================================
        // BUSCAR DADOS DO ALUNO
        // ==========================================

        db.get(
            `
            SELECT
                a.id,
                a.nome,
                a.email,
                a.created_at,
                pc.data_nascimento,
                pc.ano_escolar,
                pc.materias,
                pc.atividades,
                pc.area_interesse,
                pc.profissao_desejada,
                pc.objetivo
            FROM alunos a
            LEFT JOIN perfis_cadastro pc ON pc.aluno_id = a.id
            WHERE a.id = ?
            `,
            [alunoId],
            (erro, aluno) => {

                if (erro) {

                    console.error(
                        "Erro ao buscar aluno:",
                        erro.message
                    );

                    return res.status(500).json({
                        erro:
                            "Erro ao buscar dados do aluno."
                    });
                }

                if (!aluno) {

                    return res.status(404).json({
                        erro:
                            "Aluno não encontrado."
                    });
                }

                // ==========================================
                // BUSCAR ÚLTIMO RESULTADO DO TESTE
                // ==========================================

                db.get(
                    `
                    SELECT
                        id,
                        aluno_id,
                        perfil_principal,
                        codigo,
                        pontuacoes,
                        created_at
                    FROM resultados
                    WHERE aluno_id = ?
                    ORDER BY id DESC
                    LIMIT 1
                    `,
                    [alunoId],
                    (erro, resultado) => {

                        if (erro) {

                            console.error(
                                "Erro ao buscar resultado:",
                                erro.message
                            );

                            return res.status(500).json({
                                erro:
                                    "Erro ao buscar resultado do perfil."
                            });
                        }

                        // ==========================================
                        // FORMATAR RESULTADO
                        // ==========================================

                        let resultadoFormatado =
                            null;

                        if (resultado) {

                            let pontuacoes = {};

                            try {

                                pontuacoes =
                                    JSON.parse(
                                        resultado.pontuacoes ||
                                        "{}"
                                    );

                            } catch (e) {

                                console.error(
                                    "Erro ao interpretar pontuações:",
                                    e.message
                                );

                                pontuacoes = {};
                            }

                            resultadoFormatado = {

                                id:
                                    resultado.id,

                                aluno_id:
                                    resultado.aluno_id,

                                perfil_principal:
                                    resultado.perfil_principal,

                                codigo:
                                    resultado.codigo,

                                pontuacoes,

                                created_at:
                                    resultado.created_at
                            };
                        }

                        // ==========================================
                        // BUSCAR RESPOSTAS DO TESTE
                        // ==========================================

                        let consultaRespostas = `

                            SELECT
                                rt.id,
                                rt.aluno_id,
                                rt.resultado_id,
                                rt.pergunta_id,
                                rt.resposta,
                                rt.created_at,
                                p.pergunta,
                                p.alternativas

                            FROM respostas_teste rt

                            INNER JOIN perguntas p
                                ON p.id = rt.pergunta_id

                            WHERE rt.aluno_id = ?

                        `;

                        const parametros = [
                            alunoId
                        ];

                        // ==========================================
                        // SE EXISTIR RESULTADO,
                        // FILTRAR AS RESPOSTAS POR ELE
                        // ==========================================

                        if (
                            resultadoFormatado
                        ) {

                            consultaRespostas += `

                                AND rt.resultado_id = ?

                            `;

                            parametros.push(
                                resultadoFormatado.id
                            );
                        }

                        consultaRespostas += `

                            ORDER BY rt.pergunta_id ASC

                        `;

                        // ==========================================
                        // EXECUTAR CONSULTA DAS RESPOSTAS
                        // ==========================================

                        db.all(
                            consultaRespostas,
                            parametros,
                            (
                                erro,
                                respostas
                            ) => {

                                if (erro) {

                                    console.error(
                                        "Erro ao buscar respostas:",
                                        erro.message
                                    );

                                    return res.status(500).json({
                                        erro:
                                            "Erro ao buscar respostas do questionário."
                                    });
                                }

                                // ==========================================
                                // FORMATAR RESPOSTAS
                                // ==========================================

                                const respostasFormatadas =
                                    respostas.map(
                                        (item) => {

                                            let alternativas =
                                                [];

                                            try {

                                                alternativas =
                                                    JSON.parse(
                                                        item.alternativas ||
                                                        "[]"
                                                    );

                                            } catch (e) {

                                                alternativas =
                                                    [];
                                            }

                                            const resposta =
                                                String(
                                                    item.resposta ||
                                                    ""
                                                )
                                                    .trim()
                                                    .toUpperCase();

                                            const alternativaEscolhida =
                                                alternativas.find(
                                                    (alternativa) =>
                                                        String(
                                                            alternativa.letra ||
                                                            ""
                                                        )
                                                            .trim()
                                                            .toUpperCase() ===
                                                        resposta
                                                );

                                            return {

                                                id:
                                                    item.id,

                                                aluno_id:
                                                    item.aluno_id,

                                                resultado_id:
                                                    item.resultado_id,

                                                pergunta_id:
                                                    item.pergunta_id,

                                                pergunta:
                                                    item.pergunta,

                                                resposta,

                                                alternativa:
                                                    alternativaEscolhida
                                                        ? {

                                                            letra:
                                                                alternativaEscolhida.letra,

                                                            titulo:
                                                                alternativaEscolhida.titulo,

                                                            descricao:
                                                                alternativaEscolhida.descricao

                                                        }
                                                        : null,

                                                created_at:
                                                    item.created_at
                                            };
                                        }
                                    );

                                // ==========================================
                                // RETORNAR DADOS
                                // ==========================================

                                return res.json({

                                    sucesso: true,

                                    aluno: formatarPerfilCadastro(aluno),

                                    resultado:
                                        resultadoFormatado,

                                    respostas:
                                        respostasFormatadas
                                });
                            }
                        );
                    }
                );
            }
        );
    }
);
// ============================================================
// CORRIGIR DADOS DO PERFIL
// ============================================================

app.put(
    "/api/perfil",
    autenticarToken,
    validarOrigemConta,
    (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        const alunoId = Number(req.usuario.id);
        const nome = typeof req.body?.nome === "string"
            ? req.body.nome.trim()
            : "";
        const email = typeof req.body?.email === "string"
            ? req.body.email.trim().toLowerCase()
            : "";
        const dataNascimento = typeof req.body?.dataNascimento === "string"
            ? req.body.dataNascimento
            : null;
        const anoEscolar = typeof req.body?.anoEscolar === "string"
            ? req.body.anoEscolar
            : null;
        const areaInteresse = typeof req.body?.areaInteresse === "string"
            ? req.body.areaInteresse
            : null;
        const profissao = typeof req.body?.profissao === "string"
            ? req.body.profissao.trim()
            : null;
        const objetivo = typeof req.body?.objetivo === "string"
            ? req.body.objetivo.trim()
            : null;
        const materias = req.body?.materias;
        const atividades = req.body?.atividades;
        const dataObj = dataNascimento
            ? new Date(`${dataNascimento}T00:00:00.000Z`)
            : null;
        const dataValida = dataNascimento !== null &&
            (!dataNascimento || (
                /^\d{4}-\d{2}-\d{2}$/.test(dataNascimento) &&
                dataObj &&
                Number.isFinite(dataObj.getTime()) &&
                dataObj.toISOString().slice(0, 10) === dataNascimento &&
                dataNascimento <= new Date().toISOString().slice(0, 10)
            ));
        const anosEscolares = new Set(["", "6", "7", "8", "9", "1EM", "2EM", "3EM"]);
        const areasInteresse = new Set([
            "", "tecnologia", "engenharia", "saude", "educacao",
            "negocios", "direito", "artes", "ciencias"
        ]);
        const listaValida = valor =>
            Array.isArray(valor) &&
            valor.length <= 20 &&
            valor.every(item =>
                typeof item === "string" &&
                item.trim().length > 0 &&
                item.trim().length <= 100
            );

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0 ||
            !nome ||
            nome.length > 120 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
            email.length > 254 ||
            !dataValida ||
            !anosEscolares.has(anoEscolar) ||
            !areasInteresse.has(areaInteresse) ||
            !listaValida(materias) ||
            !listaValida(atividades) ||
            (materias.length > 0 && atividades.length === 0) ||
            (atividades.length > 0 && materias.length === 0) ||
            profissao === null ||
            profissao.length > 500 ||
            objetivo === null ||
            objetivo.length > 1000
        ) {
            return res.status(400).json({
                sucesso: false,
                erro: "Os dados de perfil enviados são inválidos."
            });
        }

        db.run("BEGIN IMMEDIATE", erroInicio => {
            if (erroInicio) {
                console.error("Erro iniciando correção do perfil:", erroInicio.message);
                return res.status(500).json({
                    sucesso: false,
                    erro: "Não foi possível corrigir os dados do perfil."
                });
            }

            function falhar(status, mensagem, erro) {
                if (erro) {
                    console.error("Erro corrigindo dados do perfil:", erro.message);
                }
                db.run("ROLLBACK", () => {
                    res.status(status).json({ sucesso: false, erro: mensagem });
                });
            }

            db.get(
                "SELECT id FROM alunos WHERE LOWER(email) = ? AND id != ?",
                [email, alunoId],
                (erroEmail, alunoExistente) => {
                    if (erroEmail) {
                        return falhar(500, "Não foi possível corrigir os dados do perfil.", erroEmail);
                    }
                    if (alunoExistente) {
                        return falhar(409, "Este e-mail já está associado a outra conta.");
                    }

                    db.run(
                        "UPDATE alunos SET nome = ?, email = ? WHERE id = ?",
                        [nome, email, alunoId],
                        erroAluno => {
                            if (erroAluno) {
                                const duplicado =
                                    isUniqueConstraintError(erroAluno);
                                return falhar(
                                    duplicado ? 409 : 500,
                                    duplicado
                                        ? "Este e-mail já está associado a outra conta."
                                        : "Não foi possível corrigir os dados do perfil.",
                                    erroAluno
                                );
                            }

                            db.run(
                                `
                                INSERT INTO perfis_cadastro (
                                    aluno_id, data_nascimento, ano_escolar, materias,
                                    atividades, area_interesse, profissao_desejada, objetivo
                                )
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                                ON CONFLICT(aluno_id) DO UPDATE SET
                                    data_nascimento = excluded.data_nascimento,
                                    ano_escolar = excluded.ano_escolar,
                                    materias = excluded.materias,
                                    atividades = excluded.atividades,
                                    area_interesse = excluded.area_interesse,
                                    profissao_desejada = excluded.profissao_desejada,
                                    objetivo = excluded.objetivo
                                `,
                                [
                                    alunoId,
                                    dataNascimento,
                                    anoEscolar,
                                    JSON.stringify(materias),
                                    JSON.stringify(atividades),
                                    areaInteresse,
                                    profissao,
                                    objetivo
                                ],
                                erroPerfil => {
                                    if (erroPerfil) {
                                        return falhar(
                                            500,
                                            "Não foi possível corrigir os dados do perfil.",
                                            erroPerfil
                                        );
                                    }
                                    db.run("COMMIT", erroCommit => {
                                        if (erroCommit) {
                                            return falhar(
                                                500,
                                                "Não foi possível corrigir os dados do perfil.",
                                                erroCommit
                                            );
                                        }
                                        return res.json({
                                            sucesso: true,
                                            aluno: {
                                                id: alunoId,
                                                nome,
                                                email,
                                                data_nascimento: dataNascimento,
                                                ano_escolar: anoEscolar,
                                                materias,
                                                atividades,
                                                area_interesse: areaInteresse,
                                                profissao_desejada: profissao,
                                                objetivo
                                            }
                                        });
                                    });
                                }
                            );
                        }
                    );
                }
            );
        });
    }
);

// ============================================================
// ÚLTIMOS RESULTADOS
// ============================================================

app.get(
    "/api/resultados/:alunoId",
    autenticarToken,
    (req, res) => {

        if (
            Number(req.params.alunoId) !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para acessar estes resultados."
            });

        }

        const alunoId = Number(
            req.params.alunoId
        );

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                erro:
                    "Aluno inválido."
            });

        }

        db.all(
            `
            SELECT
                id,
                perfil_principal,
                codigo,
                pontuacoes,
                created_at
            FROM resultados
            WHERE aluno_id = ?
            ORDER BY id DESC
            `,
            [alunoId],
            (erro, resultados) => {

                if (erro) {

                    console.error(
                        "Erro ao buscar resultados:",
                        erro.message
                    );

                    return res.status(500).json({
                        erro:
                            "Erro ao buscar resultados."
                    });

                }

                const resultadosFormatados =
                    resultados.map(
                        (item) => {

                            let pontuacoes =
                                {};

                            try {

                                pontuacoes =
                                    JSON.parse(
                                        item.pontuacoes ||
                                        "{}"
                                    );

                            } catch (e) {

                                pontuacoes =
                                    {};

                            }

                            return {

                                ...item,

                                pontuacoes

                            };

                        }
                    );

                return res.json({

                    resultados:
                        resultadosFormatados

                });

            }
        );

    }
);

// ============================================================
// POSSIBILIDADES
// ============================================================

app.get(
    "/api/possibilidades",
    (req, res) => {

        return res.json({

            sucesso: true,

            mensagem:
                "Possibilidades disponíveis no frontend."

        });

    }
);

// ============================================================
// ============================================================
//                  MEU CURRÍCULO
// ============================================================
// ============================================================

// ============================================================
// FUNÇÃO AUXILIAR
// BUSCAR OU CRIAR CURRÍCULO
// ============================================================

function buscarOuCriarCurriculo(
    alunoId,
    callback
) {

    db.get(
        `
        SELECT *
        FROM curriculos
        WHERE aluno_id = ?
        ORDER BY id DESC
        LIMIT 1
        `,
        [alunoId],
        (erro, curriculo) => {

            if (erro) {
                return callback(erro);
            }

            if (curriculo) {
                return callback(null, curriculo);
            }

            db.run(
                `
                INSERT INTO curriculos
                (
                    aluno_id,
                    titulo,
                    modelo,
                    cor
                )
                VALUES (?, ?, ?, ?)
                `,
                [
                    alunoId,
                    "Meu Currículo",
                    "moderno",
                    "#2563eb"
                ],
                function (erroCriar) {

                    if (erroCriar) {
                        return callback(
                            erroCriar
                        );
                    }

                    db.get(
                        `
                        SELECT *
                        FROM curriculos
                        WHERE id = ?
                        `,
                        [this.lastID],
                        (erroBusca, novoCurriculo) => {

                            callback(
                                erroBusca,
                                novoCurriculo
                            );

                        }
                    );

                }
            );

        }
    );

}

// ============================================================
// BUSCAR CURRÍCULO COMPLETO
// ============================================================

app.get(
    "/api/curriculo/:alunoId",
    autenticarToken,
    (req, res) => {

        if (
            Number(req.params.alunoId) !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para acessar este currículo."
            });

        }

        const alunoId =
            Number(req.params.alunoId);

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Aluno inválido."
            });

        }

        buscarOuCriarCurriculo(
            alunoId,
            (erro, curriculo) => {

                if (erro) {

                    console.error(
                        "Erro buscando currículo:",
                        erro.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao buscar currículo."
                    });

                }

                const curriculoId =
                    curriculo.id;

                const resultadoFinal = {

                    sucesso: true,

                    curriculo,

                    experiencias: [],

                    formacoes: [],

                    cursos: [],

                    habilidades: [],

                    idiomas: [],

                    projetos: []

                };

                db.all(
                    `
                    SELECT *
                    FROM curriculo_experiencias
                    WHERE curriculo_id = ?
                    ORDER BY ordem ASC, id ASC
                    `,
                    [curriculoId],
                    (erro, experiencias) => {

                        if (erro) {

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao buscar experiências."
                            });

                        }

                        resultadoFinal.experiencias =
                            experiencias;

                        db.all(
                            `
                            SELECT *
                            FROM curriculo_formacoes
                            WHERE curriculo_id = ?
                            ORDER BY ordem ASC, id ASC
                            `,
                            [curriculoId],
                            (erro, formacoes) => {

                                if (erro) {

                                    return res.status(500).json({
                                        sucesso: false,
                                        erro:
                                            "Erro ao buscar formações."
                                    });

                                }

                                resultadoFinal.formacoes =
                                    formacoes;

                                db.all(
                                    `
                                    SELECT *
                                    FROM curriculo_cursos
                                    WHERE curriculo_id = ?
                                    ORDER BY ordem ASC, id ASC
                                    `,
                                    [curriculoId],
                                    (erro, cursos) => {

                                        if (erro) {

                                            return res.status(500).json({
                                                sucesso: false,
                                                erro:
                                                    "Erro ao buscar cursos."
                                            });

                                        }

                                        resultadoFinal.cursos =
                                            cursos;

                                        db.all(
                                            `
                                            SELECT *
                                            FROM curriculo_habilidades
                                            WHERE curriculo_id = ?
                                            ORDER BY ordem ASC, id ASC
                                            `,
                                            [curriculoId],
                                            (erro, habilidades) => {

                                                if (erro) {

                                                    return res.status(500).json({
                                                        sucesso: false,
                                                        erro:
                                                            "Erro ao buscar habilidades."
                                                    });

                                                }

                                                resultadoFinal.habilidades =
                                                    habilidades;

                                                db.all(
                                                    `
                                                    SELECT *
                                                    FROM curriculo_idiomas
                                                    WHERE curriculo_id = ?
                                                    ORDER BY ordem ASC, id ASC
                                                    `,
                                                    [curriculoId],
                                                    (erro, idiomas) => {

                                                        if (erro) {

                                                            return res.status(500).json({
                                                                sucesso: false,
                                                                erro:
                                                                    "Erro ao buscar idiomas."
                                                            });

                                                        }

                                                        resultadoFinal.idiomas =
                                                            idiomas;

                                                        db.all(
                                                            `
                                                            SELECT *
                                                            FROM curriculo_projetos
                                                            WHERE curriculo_id = ?
                                                            ORDER BY ordem ASC, id ASC
                                                            `,
                                                            [curriculoId],
                                                            (erro, projetos) => {

                                                                if (erro) {

                                                                    return res.status(500).json({
                                                                        sucesso: false,
                                                                        erro:
                                                                            "Erro ao buscar projetos."
                                                                    });

                                                                }

                                                                resultadoFinal.projetos =
                                                                    projetos;

                                                                return res.json(
                                                                    resultadoFinal
                                                                );

                                                            }
                                                        );

                                                    }
                                                );

                                            }
                                        );

                                    }
                                );

                            }
                        );

                    }
                );

            }
        );

    }
);

// ============================================================
// SALVAR CURRÍCULO PRINCIPAL
// ============================================================

app.post(
    "/api/curriculo",
    (req, res) => {

        const alunoId =
            Number(req.body.aluno_id);

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Aluno não informado."
            });

        }

        const titulo =
            String(
                req.body.titulo ||
                "Meu Currículo"
            ).trim();

        const modelo =
            String(
                req.body.modelo ||
                "moderno"
            ).trim();

        const cor =
            String(
                req.body.cor ||
                "#2563eb"
            ).trim();

        const objetivo =
            String(
                req.body.objetivo ||
                ""
            ).trim();

        const sobreMim =
            String(
                req.body.sobre_mim ||
                ""
            ).trim();

        const telefone =
            String(
                req.body.telefone ||
                ""
            ).trim();

        const cidade =
            String(
                req.body.cidade ||
                ""
            ).trim();

        const linkedin =
            String(
                req.body.linkedin ||
                ""
            ).trim();

        const email =
            String(
                req.body.email ||
                ""
            ).trim();

        const foto =
            String(
                req.body.foto ||
                ""
            ).trim();

        db.get(
            `
            SELECT id
            FROM alunos
            WHERE id = ?
            `,
            [alunoId],
            (erroAluno, aluno) => {

                if (erroAluno) {

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao verificar aluno."
                    });

                }

                if (!aluno) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Aluno não encontrado."
                    });

                }

                db.get(
                    `
                    SELECT id
                    FROM curriculos
                    WHERE aluno_id = ?
                    ORDER BY id DESC
                    LIMIT 1
                    `,
                    [alunoId],
                    (erroBusca, curriculo) => {

                        if (erroBusca) {

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao buscar currículo."
                            });

                        }

                        if (curriculo) {

                            db.run(
                                `
                                UPDATE curriculos
                                SET
                                    titulo = ?,
                                    modelo = ?,
                                    cor = ?,
                                    objetivo = ?,
                                    sobre_mim = ?,
                                    telefone = ?,
                                    cidade = ?,
                                    linkedin = ?,
                                    email = ?,
                                    foto = ?,
                                    updated_at = CURRENT_TIMESTAMP
                                WHERE id = ?
                                `,
                                [
                                    titulo,
                                    modelo,
                                    cor,
                                    objetivo,
                                    sobreMim,
                                    telefone,
                                    cidade,
                                    linkedin,
                                    email,
                                    foto,
                                    curriculo.id
                                ],
                                function (erroUpdate) {

                                    if (erroUpdate) {

                                        console.error(
                                            "Erro atualizando currículo:",
                                            erroUpdate.message
                                        );

                                        return res.status(500).json({
                                            sucesso: false,
                                            erro:
                                                "Erro ao atualizar currículo."
                                        });

                                    }

                                    return res.json({

                                        sucesso: true,

                                        mensagem:
                                            "Currículo salvo com sucesso.",

                                        id:
                                            curriculo.id

                                    });

                                }
                            );

                        } else {

                            db.run(
                                `
                                INSERT INTO curriculos
                                (
                                    aluno_id,
                                    titulo,
                                    modelo,
                                    cor,
                                    objetivo,
                                    sobre_mim,
                                    telefone,
                                    cidade,
                                    linkedin,
                                    email,
                                    foto
                                )
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                `,
                                [
                                    alunoId,
                                    titulo,
                                    modelo,
                                    cor,
                                    objetivo,
                                    sobreMim,
                                    telefone,
                                    cidade,
                                    linkedin,
                                    email,
                                    foto
                                ],
                                function (erroInsert) {

                                    if (erroInsert) {

                                        console.error(
                                            "Erro criando currículo:",
                                            erroInsert.message
                                        );

                                        return res.status(500).json({
                                            sucesso: false,
                                            erro:
                                                "Erro ao criar currículo."
                                        });

                                    }

                                    return res.status(201).json({

                                        sucesso: true,

                                        mensagem:
                                            "Currículo criado com sucesso.",

                                        id:
                                            this.lastID

                                    });

                                }
                            );

                        }

                    }
                );

            }
        );

    }
);

// ============================================================
// IMPORTAR DADOS DO PERFIL PARA O CURRÍCULO
// ============================================================

app.get(
    "/api/curriculo/perfil/:alunoId",
    autenticarToken,
    (req, res) => {

        if (
            Number(req.params.alunoId) !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para acessar este perfil."
            });

        }

        const alunoId =
            Number(req.params.alunoId);

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Aluno inválido."
            });

        }

        db.get(
            `
            SELECT
                id,
                nome,
                email,
                created_at
            FROM alunos
            WHERE id = ?
            `,
            [alunoId],
            (erro, aluno) => {

                if (erro) {

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao buscar aluno."
                    });

                }

                if (!aluno) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Aluno não encontrado."
                    });

                }

                db.get(
                    `
                    SELECT
                        id,
                        aluno_id,
                        perfil_principal,
                        codigo,
                        pontuacoes,
                        created_at
                    FROM resultados
                    WHERE aluno_id = ?
                    ORDER BY id DESC
                    LIMIT 1
                    `,
                    [alunoId],
                    (erroResultado, resultado) => {

                        if (erroResultado) {

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao buscar perfil vocacional."
                            });

                        }

                        let perfil = null;

                        if (resultado) {

                            let pontuacoes = {};

                            try {

                                pontuacoes =
                                    JSON.parse(
                                        resultado.pontuacoes ||
                                        "{}"
                                    );

                            } catch (e) {

                                pontuacoes = {};

                            }

                            perfil = {

                                id:
                                    resultado.id,

                                perfil_principal:
                                    resultado.perfil_principal,

                                codigo:
                                    resultado.codigo,

                                pontuacoes

                            };

                        }

                        return res.json({

                            sucesso: true,

                            aluno,

                            perfil

                        });

                    }
                );

            }
        );

    }
);

// ============================================================
// SUGESTÕES AUTOMÁTICAS PARA O CURRÍCULO
// ============================================================

app.get(
    "/api/curriculo/sugestoes/:alunoId",
    autenticarToken,
    (req, res) => {

        if (
            Number(req.params.alunoId) !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para acessar estas sugestões."
            });

        }

        const alunoId =
            Number(req.params.alunoId);

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Aluno inválido."
            });

        }

        db.get(
            `
            SELECT
                nome
            FROM alunos
            WHERE id = ?
            `,
            [alunoId],
            (erroAluno, aluno) => {

                if (erroAluno) {

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao buscar aluno."
                    });

                }

                if (!aluno) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Aluno não encontrado."
                    });

                }

                db.get(
                    `
                    SELECT
                        perfil_principal,
                        codigo,
                        pontuacoes
                    FROM resultados
                    WHERE aluno_id = ?
                    ORDER BY id DESC
                    LIMIT 1
                    `,
                    [alunoId],
                    (erroResultado, resultado) => {

                        if (erroResultado) {

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao buscar resultado."
                            });

                        }

                        let perfil =
                            resultado
                                ? resultado.perfil_principal
                                : null;

                        const sugestoes =
                            gerarSugestoesCurriculo(
                                perfil
                            );

                        return res.json({

                            sucesso: true,

                            aluno: aluno.nome,

                            perfil,

                            sugestoes

                        });

                    }
                );

            }
        );

    }
);
// ============================================================
// GERAR SUGESTÕES BASEADAS NO RIASEC
// ============================================================

function gerarSugestoesCurriculo(perfil) {

    const sugestoes = {

        objetivo: "",

        sobre_mim: "",

        habilidades: [],

        areas: []

    };

    switch (perfil) {

        case "R":

            sugestoes.objetivo =
                "Busco uma oportunidade para desenvolver minhas habilidades práticas, técnicas e de resolução de problemas, adquirindo experiência profissional.";

            sugestoes.sobre_mim =
                "Sou uma pessoa prática, curiosa e focada em encontrar soluções. Gosto de aprender fazendo e transformar ideias em resultados.";

            sugestoes.habilidades = [
                "Resolução de problemas",
                "Trabalho prático",
                "Organização",
                "Aprendizado técnico"
            ];

            sugestoes.areas = [
                "Tecnologia",
                "Engenharia",
                "Manutenção",
                "Área técnica"
            ];

            break;

        case "I":

            sugestoes.objetivo =
                "Busco uma oportunidade para aplicar meu interesse por pesquisa, análise e resolução de problemas, desenvolvendo experiência profissional.";

            sugestoes.sobre_mim =
                "Sou uma pessoa curiosa, analítica e interessada em compreender como as coisas funcionam. Tenho facilidade para pesquisar, aprender e buscar soluções.";

            sugestoes.habilidades = [
                "Pesquisa",
                "Análise",
                "Raciocínio lógico",
                "Aprendizado"
            ];

            sugestoes.areas = [
                "Ciência",
                "Tecnologia",
                "Pesquisa",
                "Saúde"
            ];

            break;

        case "A":

            sugestoes.objetivo =
                "Busco uma oportunidade para desenvolver minha criatividade, comunicação e capacidade de criar soluções e projetos inovadores.";

            sugestoes.sobre_mim =
                "Sou uma pessoa criativa, curiosa e interessada em transformar ideias em projetos. Gosto de experimentar novas possibilidades e desenvolver soluções diferentes.";

            sugestoes.habilidades = [
                "Criatividade",
                "Comunicação",
                "Design",
                "Criação de projetos"
            ];

            sugestoes.areas = [
                "Design",
                "Comunicação",
                "Marketing",
                "Audiovisual"
            ];

            break;

        case "S":

            sugestoes.objetivo =
                "Busco uma oportunidade para desenvolver minhas habilidades de comunicação, colaboração e relacionamento, contribuindo positivamente com a equipe.";

            sugestoes.sobre_mim =
                "Sou uma pessoa colaborativa, comunicativa e interessada em ajudar outras pessoas. Gosto de trabalhar em equipe e compartilhar conhecimentos.";

            sugestoes.habilidades = [
                "Comunicação",
                "Empatia",
                "Trabalho em equipe",
                "Colaboração"
            ];

            sugestoes.areas = [
                "Educação",
                "Psicologia",
                "Recursos Humanos",
                "Atendimento"
            ];

            break;

        case "E":

            sugestoes.objetivo =
                "Busco uma oportunidade para desenvolver minhas habilidades de liderança, comunicação, organização e iniciativa, adquirindo experiência profissional.";

            sugestoes.sobre_mim =
                "Sou uma pessoa comunicativa, determinada e interessada em desenvolver projetos. Gosto de tomar iniciativa, organizar atividades e buscar resultados.";

            sugestoes.habilidades = [
                "Liderança",
                "Comunicação",
                "Iniciativa",
                "Organização"
            ];

            sugestoes.areas = [
                "Administração",
                "Empreendedorismo",
                "Gestão",
                "Negócios"
            ];

            break;

        case "C":

            sugestoes.objetivo =
                "Busco uma oportunidade para desenvolver minhas habilidades de organização, planejamento e gestão, contribuindo com responsabilidade para a equipe.";

            sugestoes.sobre_mim =
                "Sou uma pessoa organizada, responsável e atenta aos detalhes. Gosto de planejar atividades, estruturar informações e acompanhar resultados.";

            sugestoes.habilidades = [
                "Organização",
                "Planejamento",
                "Atenção aos detalhes",
                "Gestão"
            ];

            sugestoes.areas = [
                "Administração",
                "Finanças",
                "Gestão",
                "Contabilidade"
            ];

            break;

        default:

            sugestoes.objetivo =
                "Busco uma oportunidade para desenvolver minhas habilidades, adquirir experiência e iniciar minha trajetória profissional.";

            sugestoes.sobre_mim =
                "Sou uma pessoa dedicada, curiosa e interessada em aprender. Estou buscando oportunidades para desenvolver minhas habilidades e construir minha trajetória profissional.";

            sugestoes.habilidades = [
                "Comunicação",
                "Organização",
                "Trabalho em equipe",
                "Aprendizado"
            ];

            sugestoes.areas = [
                "Tecnologia",
                "Administração",
                "Comunicação",
                "Educação"
            ];

            break;

    }

    return sugestoes;

}

// ============================================================
// ADICIONAR EXPERIÊNCIA
// ============================================================

app.post(
    "/api/curriculo/:curriculoId/experiencias",
    autenticarToken,
    (req, res) => {

        const curriculoId =
            Number(req.params.curriculoId);

        if (
            !Number.isInteger(curriculoId) ||
            curriculoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Currículo inválido."
            });

        }

        db.get(
            `
            SELECT
                id,
                aluno_id
            FROM curriculos
            WHERE id = ?
            `,
            [curriculoId],
            (erroCurriculo, curriculo) => {

                if (erroCurriculo) {

                    console.error(
                        "Erro verificando currículo:",
                        erroCurriculo.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao verificar currículo."
                    });

                }

                if (!curriculo) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Currículo não encontrado."
                    });

                }

                if (
                    Number(curriculo.aluno_id) !==
                    Number(req.usuario.id)
                ) {

                    return res.status(403).json({
                        sucesso: false,
                        erro:
                            "Você não tem permissão para alterar este currículo."
                    });

                }

                const cargo =
                    String(
                        req.body.cargo || ""
                    ).trim();

                if (!cargo) {

                    return res.status(400).json({
                        sucesso: false,
                        erro:
                            "Informe o cargo."
                    });

                }

                db.run(
                    `
                    INSERT INTO curriculo_experiencias
                    (
                        curriculo_id,
                        cargo,
                        empresa,
                        inicio,
                        fim,
                        descricao,
                        ordem
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    `,
                    [
                        curriculoId,
                        cargo,
                        String(
                            req.body.empresa || ""
                        ),
                        String(
                            req.body.inicio || ""
                        ),
                        String(
                            req.body.fim || ""
                        ),
                        String(
                            req.body.descricao || ""
                        ),
                        Number(
                            req.body.ordem || 0
                        )
                    ],
                    function (erro) {

                        if (erro) {

                            console.error(
                                "Erro adicionando experiência:",
                                erro.message
                            );

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao adicionar experiência."
                            });

                        }

                        return res.status(201).json({

                            sucesso: true,

                            id:
                                this.lastID,

                            mensagem:
                                "Experiência adicionada."

                        });

                    }
                );

            }
        );

    }
);
// ============================================================
// ADICIONAR FORMAÇÃO
// ============================================================

app.post(
    "/api/curriculo/:curriculoId/formacoes",
    autenticarToken,
    (req, res) => {

        const curriculoId =
            Number(req.params.curriculoId);

        if (
            !Number.isInteger(curriculoId) ||
            curriculoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Currículo inválido."
            });

        }

        db.get(
            `
            SELECT
                id,
                aluno_id
            FROM curriculos
            WHERE id = ?
            `,
            [curriculoId],
            (erroCurriculo, curriculo) => {

                if (erroCurriculo) {

                    console.error(
                        "Erro verificando currículo:",
                        erroCurriculo.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao verificar currículo."
                    });

                }

                if (!curriculo) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Currículo não encontrado."
                    });

                }

                if (
                    Number(curriculo.aluno_id) !==
                    Number(req.usuario.id)
                ) {

                    return res.status(403).json({
                        sucesso: false,
                        erro:
                            "Você não tem permissão para alterar este currículo."
                    });

                }

                const curso =
                    String(
                        req.body.curso || ""
                    ).trim();

                if (!curso) {

                    return res.status(400).json({
                        sucesso: false,
                        erro:
                            "Informe o curso ou formação."
                    });

                }

                db.run(
                    `
                    INSERT INTO curriculo_formacoes
                    (
                        curriculo_id,
                        curso,
                        instituicao,
                        inicio,
                        fim,
                        descricao,
                        ordem
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    `,
                    [
                        curriculoId,
                        curso,
                        String(
                            req.body.instituicao || ""
                        ),
                        String(
                            req.body.inicio || ""
                        ),
                        String(
                            req.body.fim || ""
                        ),
                        String(
                            req.body.descricao || ""
                        ),
                        Number(
                            req.body.ordem || 0
                        )
                    ],
                    function (erro) {

                        if (erro) {

                            console.error(
                                "Erro ao adicionar formação:",
                                erro.message
                            );

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao adicionar formação."
                            });

                        }

                        return res.status(201).json({

                            sucesso: true,

                            id:
                                this.lastID,

                            mensagem:
                                "Formação adicionada."

                        });

                    }
                );

            }
        );

    }
);

// ============================================================
// ADICIONAR CURSO
// ============================================================

app.post(
    "/api/curriculo/:curriculoId/cursos",
    autenticarToken,
    (req, res) => {

        const curriculoId =
            Number(req.params.curriculoId);

        if (
            !Number.isInteger(curriculoId) ||
            curriculoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Currículo inválido."
            });

        }

        /*
        =====================================================
        VERIFICA SE O CURRÍCULO PERTENCE AO USUÁRIO LOGADO
        =====================================================
        */

        db.get(
            `
            SELECT
                id,
                aluno_id
            FROM curriculos
            WHERE id = ?
            `,
            [curriculoId],
            (erroCurriculo, curriculo) => {

                if (erroCurriculo) {

                    console.error(
                        "Erro verificando currículo:",
                        erroCurriculo.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao verificar currículo."
                    });

                }

                if (!curriculo) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Currículo não encontrado."
                    });

                }

                if (
                    Number(curriculo.aluno_id) !==
                    Number(req.usuario.id)
                ) {

                    return res.status(403).json({
                        sucesso: false,
                        erro:
                            "Você não tem permissão para alterar este currículo."
                    });

                }

                /*
                =================================================
                DADOS DO CURSO
                =================================================
                */

                const nome =
                    String(
                        req.body.nome || ""
                    ).trim();

                if (!nome) {

                    return res.status(400).json({
                        sucesso: false,
                        erro:
                            "Informe o nome do curso."
                    });

                }

                /*
                =================================================
                INSERE O CURSO
                =================================================
                */

                db.run(
                    `
                    INSERT INTO curriculo_cursos
                    (
                        curriculo_id,
                        nome,
                        instituicao,
                        ano,
                        descricao,
                        ordem
                    )
                    VALUES (?, ?, ?, ?, ?, ?)
                    `,
                    [
                        curriculoId,

                        nome,

                        String(
                            req.body.instituicao || ""
                        ),

                        String(
                            req.body.ano || ""
                        ),

                        String(
                            req.body.descricao || ""
                        ),

                        Number(
                            req.body.ordem || 0
                        )
                    ],
                    function (erro) {

                        if (erro) {

                            console.error(
                                "Erro ao adicionar curso:",
                                erro.message
                            );

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao adicionar curso."
                            });

                        }

                        return res.status(201).json({

                            sucesso: true,

                            id:
                                this.lastID,

                            mensagem:
                                "Curso adicionado."

                        });

                    }
                );

            }
        );

    }
);
// ============================================================
// ADICIONAR HABILIDADE
// ============================================================

app.post(
    "/api/curriculo/:curriculoId/habilidades",
    autenticarToken,
    (req, res) => {

        const curriculoId =
            Number(req.params.curriculoId);

        if (
            !Number.isInteger(curriculoId) ||
            curriculoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Currículo inválido."
            });

        }

        /*
        =====================================================
        VERIFICA SE O CURRÍCULO PERTENCE AO USUÁRIO LOGADO
        =====================================================
        */

        db.get(
            `
            SELECT
                id,
                aluno_id
            FROM curriculos
            WHERE id = ?
            `,
            [curriculoId],
            (erroCurriculo, curriculo) => {

                if (erroCurriculo) {

                    console.error(
                        "Erro verificando currículo:",
                        erroCurriculo.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao verificar currículo."
                    });

                }

                if (!curriculo) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Currículo não encontrado."
                    });

                }

                if (
                    Number(curriculo.aluno_id) !==
                    Number(req.usuario.id)
                ) {

                    return res.status(403).json({
                        sucesso: false,
                        erro:
                            "Você não tem permissão para alterar este currículo."
                    });

                }

                /*
                =================================================
                DADOS DA HABILIDADE
                =================================================
                */

                const nome =
                    String(
                        req.body.nome || ""
                    ).trim();

                let nivel =
                    Number(
                        req.body.nivel || 3
                    );

                if (!nome) {

                    return res.status(400).json({
                        sucesso: false,
                        erro:
                            "Informe a habilidade."
                    });

                }

                /*
                =================================================
                GARANTE NÍVEL ENTRE 1 E 5
                =================================================
                */

                if (nivel < 1) nivel = 1;
                if (nivel > 5) nivel = 5;

                /*
                =================================================
                INSERE A HABILIDADE
                =================================================
                */

                db.run(
                    `
                    INSERT INTO curriculo_habilidades
                    (
                        curriculo_id,
                        nome,
                        nivel,
                        ordem
                    )
                    VALUES (?, ?, ?, ?)
                    `,
                    [
                        curriculoId,

                        nome,

                        nivel,

                        Number(
                            req.body.ordem || 0
                        )
                    ],
                    function (erro) {

                        if (erro) {

                            console.error(
                                "Erro ao adicionar habilidade:",
                                erro.message
                            );

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao adicionar habilidade."
                            });

                        }

                        return res.status(201).json({

                            sucesso: true,

                            id:
                                this.lastID,

                            mensagem:
                                "Habilidade adicionada."

                        });

                    }
                );

            }
        );

    }
);
// ============================================================
// ADICIONAR IDIOMA
// ============================================================

app.post(
    "/api/curriculo/:curriculoId/idiomas",
    autenticarToken,
    (req, res) => {

        const curriculoId =
            Number(req.params.curriculoId);

        if (
            !Number.isInteger(curriculoId) ||
            curriculoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Currículo inválido."
            });

        }

        /*
        =====================================================
        VERIFICA SE O CURRÍCULO PERTENCE AO USUÁRIO LOGADO
        =====================================================
        */

        db.get(
            `
            SELECT
                id,
                aluno_id
            FROM curriculos
            WHERE id = ?
            `,
            [curriculoId],
            (erroCurriculo, curriculo) => {

                if (erroCurriculo) {

                    console.error(
                        "Erro verificando currículo:",
                        erroCurriculo.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao verificar currículo."
                    });

                }

                if (!curriculo) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Currículo não encontrado."
                    });

                }

                if (
                    Number(curriculo.aluno_id) !==
                    Number(req.usuario.id)
                ) {

                    return res.status(403).json({
                        sucesso: false,
                        erro:
                            "Você não tem permissão para alterar este currículo."
                    });

                }

                /*
                =================================================
                DADOS DO IDIOMA
                =================================================
                */

                const idioma =
                    String(
                        req.body.idioma || ""
                    ).trim();

                if (!idioma) {

                    return res.status(400).json({
                        sucesso: false,
                        erro:
                            "Informe o idioma."
                    });

                }

                /*
                =================================================
                INSERE O IDIOMA
                =================================================
                */

                db.run(
                    `
                    INSERT INTO curriculo_idiomas
                    (
                        curriculo_id,
                        idioma,
                        nivel,
                        ordem
                    )
                    VALUES (?, ?, ?, ?)
                    `,
                    [
                        curriculoId,

                        idioma,

                        String(
                            req.body.nivel || ""
                        ),

                        Number(
                            req.body.ordem || 0
                        )
                    ],
                    function (erro) {

                        if (erro) {

                            console.error(
                                "Erro ao adicionar idioma:",
                                erro.message
                            );

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao adicionar idioma."
                            });

                        }

                        return res.status(201).json({

                            sucesso: true,

                            id:
                                this.lastID,

                            mensagem:
                                "Idioma adicionado."

                        });

                    }
                );

            }
        );

    }
);
// ============================================================
// ADICIONAR PROJETO
// ============================================================

app.post(
    "/api/curriculo/:curriculoId/projetos",
    autenticarToken,
    (req, res) => {

        const curriculoId =
            Number(req.params.curriculoId);

        if (
            !Number.isInteger(curriculoId) ||
            curriculoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Currículo inválido."
            });

        }

        /*
        =====================================================
        VERIFICA SE O CURRÍCULO PERTENCE AO USUÁRIO LOGADO
        =====================================================
        */

        db.get(
            `
            SELECT
                id,
                aluno_id
            FROM curriculos
            WHERE id = ?
            `,
            [curriculoId],
            (erroCurriculo, curriculo) => {

                if (erroCurriculo) {

                    console.error(
                        "Erro verificando currículo:",
                        erroCurriculo.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao verificar currículo."
                    });

                }

                if (!curriculo) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Currículo não encontrado."
                    });

                }

                if (
                    Number(curriculo.aluno_id) !==
                    Number(req.usuario.id)
                ) {

                    return res.status(403).json({
                        sucesso: false,
                        erro:
                            "Você não tem permissão para alterar este currículo."
                    });

                }

                /*
                =================================================
                DADOS DO PROJETO
                =================================================
                */

                const nome =
                    String(
                        req.body.nome || ""
                    ).trim();

                if (!nome) {

                    return res.status(400).json({
                        sucesso: false,
                        erro:
                            "Informe o nome do projeto."
                    });

                }

                /*
                =================================================
                INSERE O PROJETO
                =================================================
                */

                db.run(
                    `
                    INSERT INTO curriculo_projetos
                    (
                        curriculo_id,
                        nome,
                        descricao,
                        link,
                        ordem
                    )
                    VALUES (?, ?, ?, ?, ?)
                    `,
                    [
                        curriculoId,

                        nome,

                        String(
                            req.body.descricao || ""
                        ),

                        String(
                            req.body.link || ""
                        ),

                        Number(
                            req.body.ordem || 0
                        )
                    ],
                    function (erro) {

                        if (erro) {

                            console.error(
                                "Erro ao adicionar projeto:",
                                erro.message
                            );

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao adicionar projeto."
                            });

                        }

                        return res.status(201).json({

                            sucesso: true,

                            id:
                                this.lastID,

                            mensagem:
                                "Projeto adicionado."

                        });

                    }
                );

            }
        );

    }
);

// ============================================================
// EXCLUIR ITEM DO CURRÍCULO
// ============================================================

const tabelasCurriculo = {

    experiencias:
        "curriculo_experiencias",

    formacoes:
        "curriculo_formacoes",

    cursos:
        "curriculo_cursos",

    habilidades:
        "curriculo_habilidades",

    idiomas:
        "curriculo_idiomas",

    projetos:
        "curriculo_projetos"

};

app.delete(
    "/api/curriculo/:curriculoId/:tipo/:itemId",
    autenticarToken,
    (req, res) => {

        const curriculoId =
            Number(req.params.curriculoId);

        const itemId =
            Number(req.params.itemId);

        const tipo =
            req.params.tipo;

        const tabela =
            tabelasCurriculo[tipo];

        /*
        =====================================================
        VALIDAÇÃO DOS IDs
        =====================================================
        */

        if (
            !Number.isInteger(curriculoId) ||
            curriculoId <= 0 ||
            !Number.isInteger(itemId) ||
            itemId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Dados inválidos."
            });

        }

        /*
        =====================================================
        VALIDAÇÃO DO TIPO
        =====================================================
        */

        if (!tabela) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Tipo de item inválido."
            });

        }

        /*
        =====================================================
        VERIFICA SE O CURRÍCULO PERTENCE AO USUÁRIO LOGADO
        =====================================================
        */

        db.get(
            `
            SELECT
                id,
                aluno_id
            FROM curriculos
            WHERE id = ?
            `,
            [curriculoId],
            (erroCurriculo, curriculo) => {

                if (erroCurriculo) {

                    console.error(
                        "Erro verificando currículo:",
                        erroCurriculo.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao verificar currículo."
                    });

                }

                if (!curriculo) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Currículo não encontrado."
                    });

                }

                if (
                    Number(curriculo.aluno_id) !==
                    Number(req.usuario.id)
                ) {

                    return res.status(403).json({
                        sucesso: false,
                        erro:
                            "Você não tem permissão para alterar este currículo."
                    });

                }

                /*
                =================================================
                EXCLUI O ITEM
                =================================================
                */

                db.run(
                    `
                    DELETE FROM ${tabela}
                    WHERE id = ?
                    AND curriculo_id = ?
                    `,
                    [
                        itemId,
                        curriculoId
                    ],
                    function (erro) {

                        if (erro) {

                            console.error(
                                "Erro excluindo item:",
                                erro.message
                            );

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao excluir item."
                            });

                        }

                        return res.json({

                            sucesso: true,

                            removidos:
                                this.changes,

                            mensagem:
                                "Item removido."

                        });

                    }
                );

            }
        );

    }
);

// ============================================================
// ATUALIZAR ITEM DO CURRÍCULO
// ============================================================
app.put(
    "/api/curriculo/:curriculoId/:tipo/:itemId",
    autenticarToken,
    (req, res) => {

        const curriculoId =
            Number(req.params.curriculoId);

        const itemId =
            Number(req.params.itemId);

        const tipo =
            req.params.tipo;

        const tabela =
            tabelasCurriculo[tipo];

        /*
        =====================================================
        VALIDAÇÃO DOS IDs
        =====================================================
        */

        if (
            !Number.isInteger(curriculoId) ||
            curriculoId <= 0 ||
            !Number.isInteger(itemId) ||
            itemId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Dados inválidos."
            });

        }

        /*
        =====================================================
        VALIDAÇÃO DO TIPO
        =====================================================
        */

        if (!tabela) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Tipo de item inválido."
            });

        }

        /*
        =====================================================
        VERIFICA SE O CURRÍCULO PERTENCE AO USUÁRIO LOGADO
        =====================================================
        */

        db.get(
            `
            SELECT
                id,
                aluno_id
            FROM curriculos
            WHERE id = ?
            `,
            [curriculoId],
            (erroCurriculo, curriculo) => {

                if (erroCurriculo) {

                    console.error(
                        "Erro verificando currículo:",
                        erroCurriculo.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao verificar currículo."
                    });

                }

                if (!curriculo) {

                    return res.status(404).json({
                        sucesso: false,
                        erro:
                            "Currículo não encontrado."
                    });

                }

                if (
                    Number(curriculo.aluno_id) !==
                    Number(req.usuario.id)
                ) {

                    return res.status(403).json({
                        sucesso: false,
                        erro:
                            "Você não tem permissão para alterar este currículo."
                    });

                }

                /*
                =================================================
                CAMPOS QUE SERÃO ATUALIZADOS
                =================================================
                */

                let campos = [];
                let valores = [];

                if (tipo === "experiencias") {

                    campos = [
                        "cargo",
                        "empresa",
                        "inicio",
                        "fim",
                        "descricao",
                        "ordem"
                    ];

                    valores = [
                        String(
                            req.body.cargo || ""
                        ),

                        String(
                            req.body.empresa || ""
                        ),

                        String(
                            req.body.inicio || ""
                        ),

                        String(
                            req.body.fim || ""
                        ),

                        String(
                            req.body.descricao || ""
                        ),

                        Number(
                            req.body.ordem || 0
                        )
                    ];

                } else if (tipo === "formacoes") {

                    campos = [
                        "curso",
                        "instituicao",
                        "inicio",
                        "fim",
                        "descricao",
                        "ordem"
                    ];

                    valores = [
                        String(
                            req.body.curso || ""
                        ),

                        String(
                            req.body.instituicao || ""
                        ),

                        String(
                            req.body.inicio || ""
                        ),

                        String(
                            req.body.fim || ""
                        ),

                        String(
                            req.body.descricao || ""
                        ),

                        Number(
                            req.body.ordem || 0
                        )
                    ];

                } else if (tipo === "cursos") {

                    campos = [
                        "nome",
                        "instituicao",
                        "ano",
                        "descricao",
                        "ordem"
                    ];

                    valores = [
                        String(
                            req.body.nome || ""
                        ),

                        String(
                            req.body.instituicao || ""
                        ),

                        String(
                            req.body.ano || ""
                        ),

                        String(
                            req.body.descricao || ""
                        ),

                        Number(
                            req.body.ordem || 0
                        )
                    ];

                } else if (tipo === "habilidades") {

                    campos = [
                        "nome",
                        "nivel",
                        "ordem"
                    ];

                    valores = [
                        String(
                            req.body.nome || ""
                        ),

                        Number(
                            req.body.nivel || 3
                        ),

                        Number(
                            req.body.ordem || 0
                        )
                    ];

                } else if (tipo === "idiomas") {

                    campos = [
                        "idioma",
                        "nivel",
                        "ordem"
                    ];

                    valores = [
                        String(
                            req.body.idioma || ""
                        ),

                        String(
                            req.body.nivel || ""
                        ),

                        Number(
                            req.body.ordem || 0
                        )
                    ];

                } else if (tipo === "projetos") {

                    campos = [
                        "nome",
                        "descricao",
                        "link",
                        "ordem"
                    ];

                    valores = [
                        String(
                            req.body.nome || ""
                        ),

                        String(
                            req.body.descricao || ""
                        ),

                        String(
                            req.body.link || ""
                        ),

                        Number(
                            req.body.ordem || 0
                        )
                    ];

                }

                /*
                =================================================
                MONTA O UPDATE
                =================================================
                */

                const partes =
                    campos.map(
                        (campo) =>
                            `${campo} = ?`
                    );

                valores.push(
                    itemId,
                    curriculoId
                );

                /*
                =================================================
                ATUALIZA O ITEM
                =================================================
                */

                db.run(
                    `
                    UPDATE ${tabela}
                    SET ${partes.join(", ")}
                    WHERE id = ?
                    AND curriculo_id = ?
                    `,
                    valores,
                    function (erro) {

                        if (erro) {

                            console.error(
                                "Erro atualizando item:",
                                erro.message
                            );

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao atualizar item."
                            });

                        }

                        return res.json({

                            sucesso: true,

                            alterados:
                                this.changes,

                            mensagem:
                                "Item atualizado."

                        });

                    }
                );

            }
        );

    }
);

// ============================================================
// PROGRESSO DO CURRÍCULO
// ============================================================

app.get(
    "/api/curriculo/progresso/:alunoId",
    autenticarToken,
    (req, res) => {

        if (
            Number(req.params.alunoId) !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para acessar este progresso."
            });

        }

        const alunoId =
            Number(req.params.alunoId);

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro:
                    "Aluno inválido."
            });

        }

        buscarOuCriarCurriculo(
            alunoId,
            (erro, curriculo) => {

                if (erro) {

                    return res.status(500).json({
                        sucesso: false,
                        erro:
                            "Erro ao buscar currículo."
                    });

                }

                const id =
                    curriculo.id;

                db.get(
                    `
                    SELECT

                        (
                            SELECT COUNT(*)
                            FROM curriculo_experiencias
                            WHERE curriculo_id = ?
                        ) AS experiencias,

                        (
                            SELECT COUNT(*)
                            FROM curriculo_formacoes
                            WHERE curriculo_id = ?
                        ) AS formacoes,

                        (
                            SELECT COUNT(*)
                            FROM curriculo_cursos
                            WHERE curriculo_id = ?
                        ) AS cursos,

                        (
                            SELECT COUNT(*)
                            FROM curriculo_habilidades
                            WHERE curriculo_id = ?
                        ) AS habilidades,

                        (
                            SELECT COUNT(*)
                            FROM curriculo_idiomas
                            WHERE curriculo_id = ?
                        ) AS idiomas,

                        (
                            SELECT COUNT(*)
                            FROM curriculo_projetos
                            WHERE curriculo_id = ?
                        ) AS projetos
                    `,
                    [
                        id,
                        id,
                        id,
                        id,
                        id,
                        id
                    ],
                    (erro, dados) => {

                        if (erro) {

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro calculando progresso."
                            });

                        }

                        let pontos = 0;

                        if (
                            curriculo.objetivo &&
                            curriculo.objetivo.trim()
                        ) {
                            pontos++;
                        }

                        if (
                            curriculo.sobre_mim &&
                            curriculo.sobre_mim.trim()
                        ) {
                            pontos++;
                        }

                        if (
                            curriculo.telefone &&
                            curriculo.telefone.trim()
                        ) {
                            pontos++;
                        }

                        if (
                            curriculo.cidade &&
                            curriculo.cidade.trim()
                        ) {
                            pontos++;
                        }

                        if (
                            curriculo.linkedin &&
                            curriculo.linkedin.trim()
                        ) {
                            pontos++;
                        }

                        if (dados.formacoes > 0) {
                            pontos++;
                        }

                        if (dados.habilidades > 0) {
                            pontos++;
                        }

                        if (dados.cursos > 0) {
                            pontos++;
                        }

                        if (dados.experiencias > 0) {
                            pontos++;
                        }

                        if (dados.projetos > 0) {
                            pontos++;
                        }

                        if (dados.idiomas > 0) {
                            pontos++;
                        }

                        const total =
                            11;

                        const percentual =
                            Math.min(
                                100,
                                Math.round(
                                    (
                                        pontos /
                                        total
                                    ) * 100
                                )
                            );

                        return res.json({

                            sucesso: true,

                            progresso: percentual,

                            preenchidos: pontos,

                            total,

                            detalhes: dados

                        });

                    }
                );

            }
        );

    }
);

// ============================================================
// INTELIGÊNCIA ARTIFICIAL - ANALISAR CURRÍCULO
// ============================================================
// ============================================================
// MEU FUTURO IA - CHAT CONVERSACIONAL
// ============================================================


// ==========================================
// STATUS DA INTELIGÊNCIA ARTIFICIAL
// ==========================================

app.get("/api/ia/status", (req, res) => {

    return res.json({
        sucesso: true,
        configurada: Boolean(openai),
        mensagem: openai
            ? "Inteligência artificial configurada e disponível."
            : "Inteligência artificial não configurada."
    });

});

const aiRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        sucesso: false,
        erro: "Limite de uso da inteligência artificial atingido. Tente novamente mais tarde."
    }
});

app.post(
    "/api/ia/chat",
    aiRateLimit,
    async (req, res) => {

        try {

            // ==========================================
            // VERIFICAR SE A IA ESTÁ CONFIGURADA
            // ==========================================

            if (!openai) {

                return res.status(503).json({
                    sucesso: false,
                    erro:
                        "A inteligência artificial não está configurada no servidor."
                });

            }


            // ==========================================
            // RECEBER DADOS DO FRONTEND
            // ==========================================

            const mensagem = String(
                req.body?.mensagem || ""
            ).trim();

            const historico =
                Array.isArray(req.body?.historico)
                    ? req.body.historico
                    : [];

            const curriculo =
                req.body?.curriculo || {};

            const contexto =
                req.body?.contexto || {};

            const perfil =
                req.body?.perfil || {};

            const testeVocacional =
                req.body?.testeVocacional || {};

            const questionarios =
                Array.isArray(req.body?.questionarios)
                    ? req.body.questionarios
                    : [];

            const metas =
                Array.isArray(req.body?.metas)
                    ? req.body.metas
                    : [];


            // ==========================================
            // VERIFICAR MENSAGEM
            // ==========================================

            if (!mensagem) {

                return res.status(400).json({
                    sucesso: false,
                    erro:
                        "Digite uma mensagem para conversar com a IA."
                });

            }


            // ==========================================
            // FUNÇÃO PARA REDUZIR TEXTOS
            // ==========================================

            function limitarTexto(valor, limite) {

                const texto = String(valor || "")
                    .replace(
                        /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
                        "[e-mail removido]"
                    )
                    .replace(
                        /(?:\+?55\s*)?(?:\(?\d{2}\)?[\s.-]*)?(?:9\d{4}|[2-8]\d{3})[\s.-]?\d{4}\b/g,
                        "[telefone removido]"
                    )
                    .replace(
                        /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g,
                        "[documento removido]"
                    )
                    .replace(
                        /\b\d{4}-\d{2}-\d{2}\b|\b\d{2}\/\d{2}\/\d{4}\b/g,
                        "[data removida]"
                    )
                    .replace(
                        /https?:\/\/\S+|www\.\S+/gi,
                        "[link removido]"
                    );

                if (texto.length <= limite) {
                    return texto;
                }

                return texto.substring(0, limite) + "...";

            }


            // ==========================================
            // REDUZIR HISTÓRICO
            // ==========================================

            const historicoResumido =
                historico
                    .slice(-6)
                    .map((item) => {

                        return {
                            role:
                                item?.role === "assistant"
                                    ? "assistant"
                                    : "user",

                            content:
                                limitarTexto(
                                    item?.content ||
                                    item?.mensagem ||
                                    "",
                                    1200
                                )
                        };

                    })
                    .filter(
                        (item) =>
                            item.content.trim() !== ""
                    );


            // ==========================================
            // REDUZIR CURRÍCULO
            // ==========================================

            const curriculoResumido = {

                objetivo:
                    limitarTexto(
                        curriculo?.objetivo,
                        500
                    ),

                sobre:
                    limitarTexto(
                        curriculo?.sobre,
                        700
                    ),

                habilidades:
                    Array.isArray(
                        curriculo?.habilidades
                    )
                        ? curriculo.habilidades
                            .slice(0, 8)
                            .map(
                                (item) =>
                                    limitarTexto(
                                        typeof item === "string"
                                            ? item
                                            : item?.nome,
                                        150
                                    )
                            )
                        : [],

                formacoes:
                    Array.isArray(
                        curriculo?.formacoes
                    )
                        ? curriculo.formacoes
                            .slice(0, 3)
                            .map((item) => ({
                                curso:
                                    limitarTexto(
                                        item?.curso,
                                        150
                                    ),

                                instituicao:
                                    limitarTexto(
                                        item?.instituicao,
                                        150
                                    )
                            }))
                        : [],

                experiencias:
                    Array.isArray(
                        curriculo?.experiencias
                    )
                        ? curriculo.experiencias
                            .slice(0, 3)
                            .map((item) => ({
                                cargo:
                                    limitarTexto(
                                        item?.cargo,
                                        150
                                    ),

                                empresa:
                                    limitarTexto(
                                        item?.empresa,
                                        150
                                    )
                            }))
                        : []

            };


            // ==========================================
            // REDUZIR PERFIL
            // ==========================================

            const perfilResumido = {

                perfil_principal:
                    limitarTexto(
                        perfil?.perfil_principal ||
                        perfil?.perfil ||
                        "",
                        300
                    ),

                codigo:
                    limitarTexto(
                        perfil?.codigo,
                        100
                    )

            };


            // ==========================================
            // REDUZIR TESTE VOCACIONAL
            // ==========================================

            const testeResumido = {

                perfil:
                    limitarTexto(
                        testeVocacional?.perfil ||
                        testeVocacional?.perfil_principal ||
                        "",
                        300
                    ),

                codigo:
                    limitarTexto(
                        testeVocacional?.codigo,
                        100
                    ),

                pontuacoes: Object.fromEntries(
                    ["R", "I", "A", "S", "E", "C"]
                        .filter(
                            codigo =>
                                Number.isFinite(
                                    Number(testeVocacional?.pontuacoes?.[codigo])
                                )
                        )
                        .map(
                            codigo => [
                                codigo,
                                Number(testeVocacional.pontuacoes[codigo])
                            ]
                        )
                )

            };


            // ==========================================
            // REDUZIR QUESTIONÁRIOS
            // ==========================================

            const questionariosResumidos =
                questionarios
                    .slice(-3)
                    .map((item) => {

                        return {

                            titulo:
                                limitarTexto(
                                    item?.titulo ||
                                    item?.nome ||
                                    "",
                                    200
                                ),

                            resposta:
                                limitarTexto(
                                    item?.resposta ||
                                    item?.resultado ||
                                    "",
                                    500
                                )

                        };

                    });


            // ==========================================
            // REDUZIR METAS
            // ==========================================

            const metasResumidas =
                metas
                    .slice(-5)
                    .map((item) => {

                        return {

                            titulo:
                                limitarTexto(
                                    item?.titulo ||
                                    item?.nome ||
                                    "",
                                    200
                                ),

                            status:
                                limitarTexto(
                                    item?.status ||
                                    "",
                                    100
                                )

                        };

                    });


            // ==========================================
            // CONTEXTO DA PÁGINA
            // ==========================================

            const contextoResumido =
                limitarTexto(
                    typeof contexto === "string"
                        ? contexto
                        : JSON.stringify(contexto),
                    500
                );


            // ==========================================
            // LIMITAR MENSAGEM DO ESTUDANTE
            // ==========================================

            const mensagemUsuario =
                limitarTexto(
                    mensagem,
                    2000
                );


            // ==========================================
            // INSTRUÇÕES DO MEU FUTURO IA
            // ==========================================

            const instrucoes = `

Você é o Meu Futuro IA, assistente inteligente da plataforma Meu Futuro.

Você conversa com estudantes e ajuda em:

- estudos;
- profissões;
- currículo;
- primeiro emprego;
- jovem aprendiz;
- estágio;
- entrevistas;
- cursos;
- universidades;
- metas;
- planejamento de carreira.

Seu papel é orientar o estudante, explicar possibilidades e ajudá-lo a tomar suas próprias decisões.

Nunca escolha o futuro do estudante por ele.

REGRAS IMPORTANTES:

1. Responda em português brasileiro.

2. Seja amigável, simples, claro e natural.

3. Para perguntas simples, responda de forma curta.

4. Normalmente responda em aproximadamente 8 a 12 linhas.

5. Não faça respostas enormes.

6. Faça no máximo 3 perguntas por resposta.

7. Não repita informações que o estudante já forneceu.

8. Use listas curtas quando necessário.

9. Não invente informações sobre o estudante.

10. Nunca invente empregos, empresas, cursos, certificados, habilidades, projetos, prêmios, experiências, formação ou conquistas.

11. Se uma informação sobre o estudante não estiver disponível, pergunte.

12. Sugestões devem ser apresentadas como sugestões, nunca como fatos.

13. O teste vocacional é apenas uma indicação e não determina a profissão do estudante.

14. Se o estudante não souber qual profissão escolher, ajude-o a descobrir seus interesses antes de indicar possibilidades.

15. Se o estudante estiver procurando emprego, jovem aprendiz ou estágio, ajude com currículo, preparação, entrevista e próximos passos.

16. Se estiver falando de currículo, utilize somente informações verdadeiras fornecidas pelo estudante.

17. Ajude o estudante a explorar profissões sem dizer que existe uma profissão obrigatoriamente melhor para ele.

18. Use o histórico da conversa para manter continuidade.

19. Não transforme uma conversa simples em uma aula enorme.

20. Seja objetivo.

`;


            // ==========================================
            // CONTEXTO DO ESTUDANTE
            // ==========================================

            const contextoEstudante = `

INFORMAÇÕES DISPONÍVEIS DO ESTUDANTE:

PERFIL:
${JSON.stringify(
    perfilResumido,
    null,
    2
)}

TESTE VOCACIONAL:
${JSON.stringify(
    testeResumido,
    null,
    2
)}

CURRÍCULO:
${JSON.stringify(
    curriculoResumido,
    null,
    2
)}

QUESTIONÁRIOS:
${JSON.stringify(
    questionariosResumidos,
    null,
    2
)}

METAS:
${JSON.stringify(
    metasResumidas,
    null,
    2
)}

CONTEXTO DA PÁGINA:
${contextoResumido}

`;


            // ==========================================
            // PREPARAR HISTÓRICO
            // ==========================================

            const historicoTexto =
                historicoResumido
                    .map((item) => {

                        return `${item.role}: ${item.content}`;

                    })
                    .join("\n");


            // ==========================================
            // PREPARAR ENTRADA FINAL
            // ==========================================

            const entradaFinal = `

${contextoEstudante}

HISTÓRICO RECENTE:
${historicoTexto || "Nenhum histórico disponível."}

NOVA MENSAGEM DO ESTUDANTE:
${mensagemUsuario}

Responda diretamente ao estudante.
`;


            // ==========================================
            // ENVIAR PARA A OPENAI
            // ==========================================

            const resposta =
                await openai.responses.create({

                    model:
                        "openai/gpt-5.6-luna",

                    instructions:
                        instrucoes,

                    input:
                        entradaFinal,

                    max_output_tokens:
                        1200

                });


            // ==========================================
            // PEGAR RESPOSTA
            // ==========================================

            const texto =
                resposta.output_text || "";


            // ==========================================
            // VERIFICAR RESPOSTA
            // ==========================================

            if (!texto.trim()) {

                return res.status(502).json({

                    sucesso: false,

                    erro:
                        "A inteligência artificial não retornou uma resposta."

                });

            }


            // ==========================================
            // DEVOLVER PARA O FRONTEND
            // ==========================================

            return res.json({

                sucesso: true,

                mensagem:
                    texto.trim()

            });


               } catch (erro) {

            console.error(
                "Erro no chat da inteligência artificial:",
                erro
            );

            if (
                erro?.status === 429 ||
                erro?.code === "rate_limit_exceeded"
            ) {

                return res.status(429).json({
                    sucesso: false,
                    erro:
                        "A inteligência artificial atingiu o limite temporário de uso. Aguarde alguns instantes e tente novamente.",
                    codigo:
                        "rate_limit_exceeded"
                });

            }

            if (
                erro?.status === 401 ||
                erro?.code === "invalid_api_key"
            ) {

                return res.status(401).json({
                    sucesso: false,
                    erro:
                        "A chave da API da inteligência artificial é inválida ou não foi configurada corretamente."
                });

            }

            return res.status(500).json({
                sucesso: false,
                erro:
                    "Não foi possível conversar com a inteligência artificial."
            });

        }

    }

);
// ============================================================
// PROFISSÕES - RESULTADO VOCACIONAL DO ALUNO
// ============================================================

app.get(
    "/api/profissoes/:alunoId",
    autenticarToken,
    (req, res) => {

        if (
            Number(req.params.alunoId) !==
            Number(req.usuario.id)
        ) {

            return res.status(403).json({
                sucesso: false,
                erro:
                    "Você não tem permissão para acessar estas profissões."
            });

        }

        const alunoId = Number(
            req.params.alunoId
        );

        if (
            !Number.isInteger(alunoId) ||
            alunoId <= 0
        ) {

            return res.status(400).json({
                sucesso: false,
                erro: "Aluno inválido."
            });

        }

        db.get(
            `
            SELECT
                id,
                nome,
                email
            FROM alunos
            WHERE id = ?
            `,
            [alunoId],
            (erroAluno, aluno) => {

                if (erroAluno) {

                    console.error(
                        "Erro ao buscar aluno:",
                        erroAluno.message
                    );

                    return res.status(500).json({
                        sucesso: false,
                        erro: "Erro ao buscar aluno."
                    });

                }

                if (!aluno) {

                    return res.status(404).json({
                        sucesso: false,
                        erro: "Aluno não encontrado."
                    });

                }

                db.get(
                    `
                    SELECT
                        id,
                        aluno_id,
                        perfil_principal,
                        codigo,
                        pontuacoes,
                        created_at
                    FROM resultados
                    WHERE aluno_id = ?
                    ORDER BY id DESC
                    LIMIT 1
                    `,
                    [alunoId],
                    (erroResultado, resultado) => {

                        if (erroResultado) {

                            console.error(
                                "Erro ao buscar resultado vocacional:",
                                erroResultado.message
                            );

                            return res.status(500).json({
                                sucesso: false,
                                erro:
                                    "Erro ao buscar resultado vocacional."
                            });

                        }

                        if (!resultado) {

                            return res.json({
                                sucesso: true,
                                aluno,
                                possuiResultado: false,
                                resultado: null
                            });

                        }

                        let pontuacoes = {};

                        try {

                            pontuacoes = JSON.parse(
                                resultado.pontuacoes || "{}"
                            );

                        } catch (erroJSON) {

                            console.error(
                                "Erro lendo pontuações:",
                                erroJSON.message
                            );

                            pontuacoes = {};

                        }

                        return res.json({

                            sucesso: true,

                            possuiResultado: true,

                            aluno,

                            resultado: {

                                id:
                                    resultado.id,

                                aluno_id:
                                    resultado.aluno_id,

                                perfil_principal:
                                    resultado.perfil_principal,

                                codigo:
                                    resultado.codigo,

                                pontuacoes,

                                created_at:
                                    resultado.created_at

                            }

                        });

                    }
                );

            }
        );

    }
);

app.use((req, res, next) => {
    if (req.path === "/api" || req.path.startsWith("/api/")) {
        return res.status(404).json({
            sucesso: false,
            erro: "Rota não encontrada."
        });
    }

    next();
});

app.use((erro, req, res, next) => {
    if (res.headersSent) {
        return next(erro);
    }

    const statusInformado =
        Number(erro.status || erro.statusCode);
    const status =
        statusInformado >= 400 && statusInformado < 500
            ? statusInformado
            : 500;

    if (status >= 500) {
        console.error(
            "Erro não tratado na requisição:",
            erro.message
        );
    }

    return res.status(status).json({
        sucesso: false,
        erro: status === 400
            ? "A requisição contém dados inválidos."
            : status === 413
                ? "A requisição excedeu o tamanho permitido."
                : "Não foi possível processar a requisição."
    });
});

// ============================================================
// SERVIDOR
// ============================================================

databaseReady
    .then(() => {
        app.listen(PORT, () => {
            console.log(
                `Servidor rodando com ${DATABASE_PROVIDER} em http://localhost:${PORT}`
            );
        });
    })
    .catch(erro => {
        console.error(
            "Não foi possível inicializar o banco de dados:",
            erro.code || erro.message
        );
        db.close(closeError => {
            if (closeError) {
                console.error(
                    "Erro encerrando a conexão do banco:",
                    closeError.code || closeError.message
                );
            }
            process.exitCode = 1;
        });
    });