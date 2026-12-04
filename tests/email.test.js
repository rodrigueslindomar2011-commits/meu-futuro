
const test = require("node:test");
const assert = require("node:assert/strict");

const { createBrevoMailer } = require("../backend/email");

test("recusa envio quando a Brevo não está configurada", async () => {
    const mailer = createBrevoMailer({
        apiKey: "",
        senderEmail: "",
        fetchImpl: async () => {
            throw new Error("Não deveria executar o envio.");
        }
    });

    assert.equal(mailer.configured, false);

    await assert.rejects(
        mailer.send({
            to: "aluno@example.test",
            subject: "Teste",
            text: "Teste",
            html: "<p>Teste</p>"
        }),
        /não configurado/
    );
});

test("envia e-mail usando a API HTTPS da Brevo", async () => {
    let chamada;

    const mailer = createBrevoMailer({
        apiKey: "chave-ficticia-de-teste",
        senderEmail: "contato@example.test",
        senderName: "Meu Futuro",
        fetchImpl: async (url, options) => {
            chamada = { url, options };
            return { ok: true, status: 201 };
        }
    });

    assert.equal(mailer.configured, true);

    const resultado = await mailer.send({
        to: "aluno@example.test",
        subject: "Redefinição de senha",
        text: "Mensagem de teste",
        html: "<p>Mensagem de teste</p>"
    });

    assert.equal(resultado, true);
    assert.equal(
        chamada.url,
        "https://api.brevo.com/v3/smtp/email"
    );
    assert.equal(chamada.options.method, "POST");
    assert.equal(
        chamada.options.headers["api-key"],
        "chave-ficticia-de-teste"
    );

    const corpo = JSON.parse(chamada.options.body);

    assert.equal(corpo.sender.email, "contato@example.test");
    assert.equal(corpo.to[0].email, "aluno@example.test");
    assert.equal(corpo.subject, "Redefinição de senha");
});

test("identifica falha de resposta da API da Brevo", async () => {
    const mailer = createBrevoMailer({
        apiKey: "chave-ficticia-de-teste",
        senderEmail: "contato@example.test",
        fetchImpl: async () => ({
            ok: false,
            status: 401
        })
    });

    await assert.rejects(
        mailer.send({
            to: "aluno@example.test",
            subject: "Teste",
            text: "Teste",
            html: "<p>Teste</p>"
        }),
        /HTTP 401/
    );
});
