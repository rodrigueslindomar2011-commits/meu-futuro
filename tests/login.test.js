const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

test("submit do formulário chama a API e redireciona após autenticar", async () => {
    const source = fs.readFileSync(
        path.join(__dirname, "..", "frontend", "js", "login.js"),
        "utf8"
    );
    const handlers = {};
    const storedValues = new Map();
    const alerts = [];
    let request;
    let prevented = false;
    const elements = {
        email: {
            value: "  aluno@example.test  ",
            checkValidity: () => true,
            focus() {}
        },
        senha: { value: "SenhaSegura123!" },
        loginForm: {
            addEventListener(type, handler) {
                handlers[type] = handler;
            }
        }
    };
    const window = {
        meuFuturoStorage: {
            setItem(key, value) {
                storedValues.set(key, value);
            }
        },
        location: { href: "" }
    };
    const context = {
        document: {
            getElementById: id => elements[id] || null
        },
        window,
        localStorage: { removeItem() {} },
        fetch: async (url, options) => {
            request = { url, options };
            return {
                ok: true,
                json: async () => ({
                    aluno: { id: 17, nome: "Estudante de teste" }
                })
            };
        },
        alert: message => alerts.push(message),
        console: { error() {} }
    };

    vm.runInNewContext(source, context);

    assert.equal(typeof handlers.submit, "function");
    await handlers.submit({
        preventDefault() {
            prevented = true;
        }
    });

    assert.equal(prevented, true);
    assert.equal(request.url, "/api/login");
    assert.equal(request.options.method, "POST");
    assert.equal(request.options.credentials, "same-origin");
    assert.deepEqual(
        JSON.parse(request.options.body),
        { email: "aluno@example.test", senha: "SenhaSegura123!" }
    );
    assert.deepEqual(
        JSON.parse(storedValues.get("aluno")),
        { id: 17, nome: "Estudante de teste" }
    );
    assert.equal(window.location.href, "aluno/dashboard.html");
    assert.deepEqual(alerts, []);
});
