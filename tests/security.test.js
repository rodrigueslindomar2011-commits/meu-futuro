const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const test = require("node:test");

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
    const environment = {
        ...process.env,
        NODE_ENV: "test",
        PORT: String(port),
        DATABASE_PATH: path.join(directory, "test.sqlite"),
        JWT_SECRET: crypto.randomBytes(48).toString("base64url")
    };

    delete environment.RENDER;
    delete environment.PUBLIC_BASE_URL;
    delete environment.LEGAL_CONTROLLER_NAME;
    delete environment.PRIVACY_CONTACT_EMAIL;
    delete environment.SMTP_HOST;
    delete environment.SMTP_PORT;
    delete environment.SMTP_USER;
    delete environment.SMTP_PASSWORD;
    delete environment.SMTP_FROM;
    delete environment.GA_MEASUREMENT_ID;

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

test("sessão, autorização, consentimento e redefinição segura", async () => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "meu-futuro-security-")
    );
    const port = await findAvailablePort();
    const { child, baseUrl, output } =
        await startServer(directory, port);

    try {
        const unauthorized = await fetch(`${baseUrl}/api/aluno/1`);
        assert.equal(unauthorized.status, 401);

        const unauthorizedAi = await fetch(`${baseUrl}/api/ia/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mensagem: "teste" })
        });
        assert.equal(unauthorizedAi.status, 401);

        const deniedSignup = await fetch(`${baseUrl}/api/cadastro`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                nome: "Estudante de teste",
                email: "sem-aceite@example.test",
                senha: "SenhaSegura123!"
            })
        });
        assert.equal(deniedSignup.status, 400);

        const emailReset = await fetch(`${baseUrl}/api/alterar-senha`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: "sem-aceite@example.test",
                novaSenha: "SenhaSeguraNova123!"
            })
        });
        assert.equal(emailReset.status, 400);

        const accountEmail =
            `aluno-${crypto.randomBytes(6).toString("hex")}@example.test`;
        const signup = await fetch(`${baseUrl}/api/cadastro`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                nome: "Estudante de teste",
                email: accountEmail,
                senha: "SenhaSegura123!",
                aceitouTermos: true,
                reconheceuPrivacidade: true
            })
        });
        const signupBody = await signup.json();
        assert.equal(signup.status, 201, JSON.stringify(signupBody));
        const account = signupBody;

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
        const cookie = setCookie.split(";")[0];

        const ownProfile = await fetch(
            `${baseUrl}/api/aluno/${account.aluno.id}`,
            { headers: { Cookie: cookie } }
        );
        assert.equal(ownProfile.status, 200);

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
    } finally {
        child.kill();
        await once(child, "exit");
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
