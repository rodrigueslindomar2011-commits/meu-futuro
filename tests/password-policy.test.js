const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { TextEncoder } = require("node:util");
const vm = require("node:vm");
const test = require("node:test");

test("cadastro permite senha simples de oito caracteres e confere a repetição", () => {
    const source = fs.readFileSync(
        path.join(__dirname, "..", "frontend", "js", "cadastro.js"),
        "utf8"
    );
    const fields = {
        nome: { value: "Estudante sintético" },
        dataNascimento: { value: "2008-03-14" },
        email: { value: "aluno@example.test" },
        senha: { value: "1234567" },
        confirmarSenha: { value: "1234567", focus() {} },
        anoEscolar: { value: "2EM" }
    };
    const alerts = [];
    const context = {
        TextEncoder,
        alert: message => alerts.push(message),
        document: {
            addEventListener() {},
            getElementById: id => fields[id]
        }
    };

    vm.runInNewContext(source, context);

    assert.equal(context.validarEtapa1(), false);
    assert.equal(
        alerts.pop(),
        "Sua senha precisa ter pelo menos 8 caracteres. Tente criar uma senha um pouco maior."
    );

    fields.senha.value = "12345678";
    fields.confirmarSenha.value = "12345678";
    assert.equal(context.validarEtapa1(), true);

    fields.senha.value = "12345678";
    fields.confirmarSenha.value = "87654321";
    assert.equal(context.validarEtapa1(), false);
    assert.equal(
        alerts.pop(),
        "As senhas não conferem. Confira os dois campos."
    );
});
