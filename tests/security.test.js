const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const test = require("node:test");
const bcrypt = require("bcryptjs");
const { createDatabase } = require("../backend/database");

async function findAvailablePort() {
    const server = net.createServer();

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });

    const { port } = server.address();
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });

    return port;
}

async function startServer(directory, port) {
    const databaseProvider =
        process.env.TEST_DATABASE_PROVIDER || "sqlite";
    const environment = {
        ...process.env,
        NODE_ENV: "test",
        PORT: String(port),
        DATABASE_PROVIDER: databaseProvider,
        DATABASE_PATH: path.join(directory, "test.sqlite"),
        DATABASE_URL: "",
        JWT_SECRET: crypto.randomBytes(48).toString("base64url")
    };

    if (databaseProvider === "postgres") {
        if (
            !process.env.TEST_DATABASE_URL ||
            process.env.TEST_DATABASE_CONFIRMATION !==
                "disposable-staging-database"
        ) {
            throw new Error(
                "PostgreSQL tests require TEST_DATABASE_URL and explicit disposable-staging-database confirmation."
            );
        }
        environment.DATABASE_URL = process.env.TEST_DATABASE_URL;
    } else if (databaseProvider !== "sqlite") {
        throw new Error("TEST_DATABASE_PROVIDER must be sqlite or postgres.");
    }

    delete environment.RENDER;
    [
        "PUBLIC_BASE_URL",
        "LEGAL_CONTROLLER_NAME",
        "PRIVACY_CONTACT_EMAIL",
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_USER",
        "SMTP_PASSWORD",
        "SMTP_FROM",
        "GA_MEASUREMENT_ID",
        "OPENROUTER_API_KEY"
    ].forEach(name => {
        environment[name] = "";
    });

    const child = spawn(
        process.execPath,
        [path.join(__dirname, "..", "backend", "server.js")],
        {
            cwd: path.join(__dirname, ".."),
            env: environment,
            stdio: ["ignore", "pipe", "pipe"]
        }
    );

    let output = "";
    child.stdout.on("data", chunk => { output += chunk.toString(); });
    child.stderr.on("data", chunk => { output += chunk.toString(); });

    const baseUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 15000;

    while (Date.now() < deadline) {
        if (child.exitCode !== null) {
            throw new Error(`Servidor de teste encerrou: ${output}`);
        }

        try {
            const response = await fetch(`${baseUrl}/api/config/public`);
            if (response.ok) {
                return { child, baseUrl, output: () => output };
            }
        } catch {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    child.kill();
    throw new Error(`Servidor de teste não iniciou: ${output}`);
}

test("rejeita token inválido de redefinição de senha", async () => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "meu-futuro-reset-")
    );
    const port = await findAvailablePort();
    const { child, baseUrl } = await startServer(directory, port);

    try {
        const response = await fetch(`${baseUrl}/api/alterar-senha`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                token: "token-invalido",
                novaSenha: "SenhaSeguraNova123!"
            })
        });

        assert.equal(response.status, 400);

        const unknownEmailLogin = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: "inexistente@example.test",
                senha: "SenhaSegura123!"
            })
        });
        assert.equal(unknownEmailLogin.status, 401);
    } finally {
        child.kill();
        await once(child, "exit");
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test("sessão, autorização, consentimento e redefinição segura", async () => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "meu-futuro-security-")
    );
    const port = await findAvailablePort();
    const { child, baseUrl, output } =
        await startServer(directory, port);

    try {
        const pages = [
            "login.html",
            "cadastro.html",
            "privacidade.html",
            "cookies.html",
            "perfil.html",
            "aluno/perfil.html",
            "aluno/dashboard.html",
            "dashboard.html",
            "questionarios.html",
            "resultados.html",
            "faculdades.html",
            "bolsas.html",
            "profissoes.html",
            "custos.html",
            "moradias.html",
            "planejamento.html",
            "metas.html",
            "aluno/curriculo.html"
        ];
        for (const page of pages) {
            const response = await fetch(`${baseUrl}/${page}`);
            assert.equal(response.status, 200, `${page} should be served`);
            assert.match(
                response.headers.get("content-type"),
                /text\/html/
            );
        }

        const sameOriginLogout = await fetch(`${baseUrl}/api/logout`, {
            method: "POST",
            headers: { Origin: baseUrl }
        });
        assert.equal(sameOriginLogout.status, 200);

        const crossOriginLogin = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Origin: "https://attacker.example"
            },
            body: JSON.stringify({
                email: "student@example.test",
                senha: "irrelevante"
            })
        });
        assert.equal(crossOriginLogin.status, 403);

        const unauthorized = await fetch(`${baseUrl}/api/aluno/1`);
        assert.equal(unauthorized.status, 401);

        const unauthorizedAi = await fetch(`${baseUrl}/api/ia/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mensagem: "teste" })
        });
        assert.equal(unauthorizedAi.status, 401);

        const unauthorizedExport = await fetch(`${baseUrl}/api/dados/exportar`);
        assert.equal(unauthorizedExport.status, 401);

        const unauthorizedProfileCorrection = await fetch(`${baseUrl}/api/perfil`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({})
        });
        assert.equal(unauthorizedProfileCorrection.status, 401);

        const deniedSignup = await fetch(`${baseUrl}/api/cadastro`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                nome: "Estudante de teste",
                email: "sem-aceite@example.test",
                senha: "SenhaSegura123!",
                confirmarSenha: "SenhaSegura123!",
                dataNascimento: "2008-03-14",
                anoEscolar: "2EM",
                materias: ["matematica"],
                atividades: ["programar"],
                aceitouTermos: false,
                reconheceuPrivacidade: false
            })
        });
        assert.equal(deniedSignup.status, 400);

        const incompleteProfileSignup = await fetch(`${baseUrl}/api/cadastro`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                nome: "Cadastro incompleto",
                email: "perfil-incompleto@example.test",
                senha: "SenhaSegura123!",
                confirmarSenha: "SenhaSegura123!",
                aceitouTermos: true,
                reconheceuPrivacidade: true
            })
        });
        assert.equal(incompleteProfileSignup.status, 400);

        const invalidSignup = await fetch(`${baseUrl}/api/cadastro`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                nome: "Estudante de teste",
                email: "data-invalida@example.test",
                senha: "SenhaSegura123!",
                confirmarSenha: "SenhaSegura123!",
                dataNascimento: "2024-02-31",
                anoEscolar: "2EM",
                materias: ["matematica"],
                atividades: ["programar"],
                aceitouTermos: true,
                reconheceuPrivacidade: true
            })
        });
        assert.equal(invalidSignup.status, 400);

        let accountEmail =
            `aluno-${crypto.randomBytes(6).toString("hex")}@example.test`;
        const signup = await fetch(`${baseUrl}/api/cadastro`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                nome: "Estudante de teste",
                email: accountEmail,
                senha: "SenhaSegura123!",
                confirmarSenha: "SenhaSegura123!",
                dataNascimento: "2008-03-14",
                anoEscolar: "2EM",
                materias: ["matematica", "historia"],
                atividades: ["programar", "ajudar"],
                areaInteresse: "tecnologia",
                profissao: "Engenharia de software",
                objetivo: "Ingressar em uma universidade",
                aceitouTermos: true,
                reconheceuPrivacidade: true
            })
        });
        const signupBody = await signup.json();
        assert.equal(signup.status, 201, JSON.stringify(signupBody));
        const account = signupBody;

        const duplicateSignup = await fetch(`${baseUrl}/api/cadastro`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                nome: "Estudante duplicado",
                email: accountEmail,
                senha: "OutraSenhaSegura123!",
                confirmarSenha: "OutraSenhaSegura123!",
                dataNascimento: "2008-03-14",
                anoEscolar: "2EM",
                materias: ["matematica"],
                atividades: ["programar"],
                aceitouTermos: true,
                reconheceuPrivacidade: true
            })
        });
        assert.equal(duplicateSignup.status, 409);

        const login = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: accountEmail,
                senha: "SenhaSegura123!"
            })
        });
        assert.equal(login.status, 200);
        const loginBody = await login.json();
        assert.equal("token" in loginBody, false);

        const setCookie = login.headers.get("set-cookie");
        assert.match(setCookie, /HttpOnly/i);
        assert.match(setCookie, /SameSite=Lax/i);
        assert.match(setCookie, /Path=\//i);
        assert.match(setCookie, /Max-Age=604800/i);
        assert.doesNotMatch(setCookie, /;\s*Secure(?:;|$)/i);
        const cookie = setCookie.split(";")[0];

        const invalidLogin = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: accountEmail,
                senha: "SenhaErradaSegura123!"
            })
        });
        assert.equal(invalidLogin.status, 401);

        const ownProfile = await fetch(
            `${baseUrl}/api/aluno/${account.aluno.id}`,
            { headers: { Cookie: cookie } }
        );
        assert.equal(ownProfile.status, 200);
        const ownProfileBody = await ownProfile.json();
        assert.equal(ownProfileBody.aluno.data_nascimento, "2008-03-14");
        assert.equal(ownProfileBody.aluno.ano_escolar, "2EM");
        assert.deepEqual(ownProfileBody.aluno.materias, ["matematica", "historia"]);
        assert.deepEqual(ownProfileBody.aluno.atividades, ["programar", "ajudar"]);
        assert.equal(ownProfileBody.aluno.area_interesse, "tecnologia");
        assert.equal(
            ownProfileBody.aluno.profissao_desejada,
            "Engenharia de software"
        );
        assert.equal(
            ownProfileBody.aluno.objetivo,
            "Ingressar em uma universidade"
        );

        const profile = await fetch(
            `${baseUrl}/api/perfil/${account.aluno.id}`,
            { headers: { Cookie: cookie } }
        );
        assert.equal(profile.status, 200);
        const profileBody = await profile.json();
        assert.equal(profileBody.aluno.area_interesse, "tecnologia");

        const otherOwnProfile = await fetch(
            `${baseUrl}/api/perfil/${account.aluno.id + 1}`,
            { headers: { Cookie: cookie } }
        );
        assert.equal(otherOwnProfile.status, 403);

        const invalidCorrection = await fetch(`${baseUrl}/api/perfil`, {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                Cookie: cookie,
                Origin: baseUrl
            },
            body: JSON.stringify({
                nome: "Estudante corrigido",
                email: accountEmail,
                dataNascimento: "2024-02-31",
                anoEscolar: "2EM",
                materias: ["matematica"],
                atividades: ["programar"],
                areaInteresse: "artes",
                profissao: "Designer",
                objetivo: "Revisar perfil"
            })
        });
        assert.equal(invalidCorrection.status, 400);

        const correctedEmail = `corrigido-${accountEmail}`;
        const correction = await fetch(`${baseUrl}/api/perfil`, {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                Cookie: cookie,
                Origin: baseUrl
            },
            body: JSON.stringify({
                nome: "Estudante corrigido",
                email: correctedEmail,
                dataNascimento: "2008-03-14",
                anoEscolar: "2EM",
                materias: ["matematica"],
                atividades: ["programar"],
                areaInteresse: "artes",
                profissao: "Designer",
                objetivo: "Revisar perfil"
            })
        });
        assert.equal(correction.status, 200);
        assert.equal((await correction.json()).aluno.email, correctedEmail);
        accountEmail = correctedEmail;
        const correctedProfile = await fetch(
            `${baseUrl}/api/aluno/${account.aluno.id}`,
            { headers: { Cookie: cookie } }
        );
        const correctedProfileBody = await correctedProfile.json();
        assert.equal(correctedProfileBody.aluno.nome, "Estudante corrigido");
        assert.equal(correctedProfileBody.aluno.area_interesse, "artes");

        const questionsResponse = await fetch(
            `${baseUrl}/api/teste-vocacional/perguntas`
        );
        assert.equal(questionsResponse.status, 200);
        const questionsBody = await questionsResponse.json();
        assert.ok(questionsBody.perguntas.length > 0);

        const quizResponse = await fetch(
            `${baseUrl}/api/teste-vocacional`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Cookie: cookie
                },
                body: JSON.stringify({
                    aluno_id: account.aluno.id,
                    respostas: [{
                        pergunta_id: questionsBody.perguntas[0].id,
                        resposta: "R"
                    }]
                })
            }
        );
        assert.equal(quizResponse.status, 200);
        const quizBody = await quizResponse.json();
        assert.equal(quizBody.resultado.perfil_principal, "R");

        const savedResult = await fetch(
            `${baseUrl}/api/teste-vocacional/resultado/${account.aluno.id}`,
            { headers: { Cookie: cookie } }
        );
        assert.equal(savedResult.status, 200);
        assert.equal(
            (await savedResult.json()).resultado.id,
            quizBody.resultado.id
        );

        const curriculumUrl =
            `${baseUrl}/api/curriculo/${account.aluno.id}`;
        const emptyCurriculum = await fetch(
            curriculumUrl,
            { headers: { Cookie: cookie } }
        );
        assert.equal(emptyCurriculum.status, 200);
        assert.equal(
            (await emptyCurriculum.json()).curriculo.aluno_id,
            account.aluno.id
        );

        const saveCurriculum = await fetch(
            `${baseUrl}/api/curriculo`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Cookie: cookie
                },
                body: JSON.stringify({
                    aluno_id: account.aluno.id,
                    titulo: "Currículo de teste",
                    objetivo: "Conseguir um estágio"
                })
            }
        );
        assert.equal(saveCurriculum.status, 200);

        const persistedCurriculum = await fetch(
            curriculumUrl,
            { headers: { Cookie: cookie } }
        );
        assert.equal(persistedCurriculum.status, 200);
        assert.equal(
            (await persistedCurriculum.json()).curriculo.titulo,
            "Currículo de teste"
        );

        const exportResponse = await fetch(
            `${baseUrl}/api/dados/exportar`,
            { headers: { Cookie: cookie } }
        );
        assert.equal(exportResponse.status, 200);
        const exportBody = await exportResponse.json();
        assert.equal(exportBody.dados.conta[0].email, accountEmail);
        assert.equal(
            exportBody.dados.curriculos[0].titulo,
            "Currículo de teste"
        );
        assert.equal("senha" in exportBody.dados.conta[0], false);

        const crossOriginDeletion = await fetch(`${baseUrl}/api/conta`, {
            method: "DELETE",
            headers: {
                "Content-Type": "application/json",
                Cookie: cookie,
                Origin: "https://attacker.example"
            },
            body: JSON.stringify({
                senha: "SenhaSegura123!",
                confirmacao: "EXCLUIR"
            })
        });
        assert.equal(crossOriginDeletion.status, 403);

        const rejectedDeletion = await fetch(`${baseUrl}/api/conta`, {
            method: "DELETE",
            headers: {
                "Content-Type": "application/json",
                Cookie: cookie,
                Origin: baseUrl
            },
            body: JSON.stringify({
                senha: "SenhaIncorreta123!",
                confirmacao: "EXCLUIR"
            })
        });
        assert.equal(rejectedDeletion.status, 403);

        const unconfiguredAi = await fetch(`${baseUrl}/api/ia/chat`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Cookie: cookie
            },
            body: JSON.stringify({ mensagem: "teste" })
        });
        assert.equal(unconfiguredAi.status, 503);
        assert.equal("detalhes" in await unconfiguredAi.json(), false);

        const otherProfile = await fetch(
            `${baseUrl}/api/aluno/${account.aluno.id + 1}`,
            { headers: { Cookie: cookie } }
        );
        assert.equal(otherProfile.status, 403);

        const otherCurriculum = await fetch(`${baseUrl}/api/curriculo`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Cookie: cookie
            },
            body: JSON.stringify({
                aluno_id: account.aluno.id + 1,
                titulo: "Não deve ser criado"
            })
        });
        assert.equal(otherCurriculum.status, 403);

        const recoveryWithoutSmtp = await fetch(
            `${baseUrl}/api/recuperar-senha`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: accountEmail })
            }
        );
        assert.equal(recoveryWithoutSmtp.status, 503);

        const logout = await fetch(`${baseUrl}/api/logout`, {
            method: "POST",
            headers: { Cookie: cookie }
        });
        assert.equal(logout.status, 200);

        const revokedSession = await fetch(
            `${baseUrl}/api/aluno/${account.aluno.id}`,
            { headers: { Cookie: cookie } }
        );
        assert.equal(revokedSession.status, 401);

        const loginForDeletion = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: accountEmail,
                senha: "SenhaSegura123!"
            })
        });
        assert.equal(loginForDeletion.status, 200);
        const deletionCookie = loginForDeletion.headers.get("set-cookie").split(";")[0];
        const deletion = await fetch(`${baseUrl}/api/conta`, {
            method: "DELETE",
            headers: {
                "Content-Type": "application/json",
                Cookie: deletionCookie,
                Origin: baseUrl
            },
            body: JSON.stringify({
                senha: "SenhaSegura123!",
                confirmacao: "EXCLUIR"
            })
        });
        assert.equal(deletion.status, 200, await deletion.text());

        const deletedAccountSession = await fetch(
            `${baseUrl}/api/aluno/${account.aluno.id}`,
            { headers: { Cookie: deletionCookie } }
        );
        assert.equal(deletedAccountSession.status, 401);

        const deletedAccountLogin = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: accountEmail,
                senha: "SenhaSegura123!"
            })
        });
        assert.equal(deletedAccountLogin.status, 401);
    } finally {
        child.kill();
        await once(child, "exit");
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test("cadastro aceita senhas a partir de oito caracteres e mantém contas antigas", async () => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "meu-futuro-password-policy-")
    );
    const port = await findAvailablePort();
    const { child, baseUrl } = await startServer(directory, port);
    let database;
    const emailForTest = prefix =>
        `${prefix}-${crypto.randomBytes(6).toString("hex")}@example.test`;

    const signup = (email, senha, confirmarSenha = senha) =>
        fetch(`${baseUrl}/api/cadastro`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                nome: "Estudante sintético",
                dataNascimento: "2008-03-14",
                email,
                senha,
                confirmarSenha,
                anoEscolar: "2EM",
                materias: ["matematica"],
                atividades: ["programar"],
                aceitouTermos: true,
                reconheceuPrivacidade: true
            })
        });

    try {
        const shortPassword = await signup(
            emailForTest("senha-curta"),
            "1234567"
        );
        assert.equal(shortPassword.status, 400);
        assert.equal(
            (await shortPassword.json()).erro,
            "Sua senha precisa ter pelo menos 8 caracteres. Tente criar uma senha um pouco maior."
        );

        const mismatch = await signup(
            emailForTest("senha-divergente"),
            "senha123",
            "senha321"
        );
        assert.equal(mismatch.status, 400);
        assert.equal(
            (await mismatch.json()).erro,
            "As senhas não conferem. Confira os dois campos."
        );

        const exactEmail = emailForTest("senha-oito");
        const exactLength = await signup(exactEmail, "senha123");
        assert.equal(exactLength.status, 201);
        const exactAccount = await exactLength.json();

        const longer = await signup(
            emailForTest("senha-longa"),
            "senha-mais-longa"
        );
        assert.equal(longer.status, 201);

        database = createDatabase({
            provider: process.env.TEST_DATABASE_PROVIDER || "sqlite",
            databasePath: path.join(directory, "test.sqlite"),
            databaseUrl: process.env.TEST_DATABASE_URL
        });
        const stored = await database.getAsync(
            "SELECT senha FROM alunos WHERE email = ?",
            [exactEmail]
        );
        assert.notEqual(stored.senha, "senha123");
        assert.match(stored.senha, /^\$2[aby]\$12\$/);
        assert.equal(await bcrypt.compare("senha123", stored.senha), true);

        const legacyPassword = "antiga7";
        const legacyHash = await bcrypt.hash(legacyPassword, 12);
        await database.runAsync(
            "UPDATE alunos SET senha = ? WHERE email = ?",
            [legacyHash, exactEmail]
        );
        await database.waitForIdle();

        const legacyLogin = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: exactEmail,
                senha: legacyPassword
            })
        });
        assert.equal(legacyLogin.status, 200);

        const resetToken = crypto.randomBytes(32).toString("hex");
        const resetTokenHash = crypto.createHash("sha256")
            .update(resetToken)
            .digest("hex");
        await database.runAsync(
            `
            INSERT INTO tokens_redefinicao_senha
                (aluno_id, token_hash, expires_at)
            VALUES (?, ?, datetime('now', '+30 minutes'))
            `,
            [exactAccount.aluno.id, resetTokenHash]
        );
        await database.waitForIdle();

        const resetPassword = await fetch(`${baseUrl}/api/alterar-senha`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                token: resetToken,
                novaSenha: "nova1234"
            })
        });
        assert.equal(resetPassword.status, 200);

        const resetStored = await database.getAsync(
            "SELECT senha FROM alunos WHERE email = ?",
            [exactEmail]
        );
        assert.notEqual(resetStored.senha, "nova1234");
        assert.equal(await bcrypt.compare("nova1234", resetStored.senha), true);

        const loginAfterReset = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: exactEmail,
                senha: "nova1234"
            })
        });
        assert.equal(loginAfterReset.status, 200);

        const wrongPassword = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: exactEmail,
                senha: "incorreta"
            })
        });
        assert.equal(wrongPassword.status, 401);
    } finally {
        if (database) {
            await new Promise((resolve, reject) => {
                database.close(error => error ? reject(error) : resolve());
            });
        }
        child.kill();
        await once(child, "exit");
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
