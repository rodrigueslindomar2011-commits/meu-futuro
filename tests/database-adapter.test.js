const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const {
    PostgresDatabase,
    compilePostgresSql
} = require("../backend/database");

class FakePool extends EventEmitter {
    constructor() {
        super();
        this.statements = [];
        this.releases = 0;
        this.client = {
            query: async (sql, params = []) => {
                this.statements.push({ sql, params, connection: "client" });
                if (/^INSERT INTO alunos/i.test(sql)) {
                    return { rows: [{ id: "42" }], rowCount: 1 };
                }
                if (/^SELECT id FROM alunos/i.test(sql)) {
                    return { rows: [{ id: 42 }], rowCount: 1 };
                }
                return { rows: [], rowCount: 1 };
            },
            release: () => { this.releases += 1; }
        };
    }

    connect() {
        return Promise.resolve(this.client);
    }

    query(sql, params = []) {
        this.statements.push({ sql, params, connection: "pool" });
        return Promise.resolve({ rows: [], rowCount: 1 });
    }

    end() {
        return Promise.resolve();
    }
}

test("compila sintaxe SQLite para PostgreSQL sem alterar literais e comentários", () => {
    assert.equal(
        compilePostgresSql(
            "SELECT '?' AS literal, ? AS valor -- ?\nFROM alunos WHERE id = ?"
        ),
        "SELECT '?' AS literal, $1 AS valor -- ?\nFROM alunos WHERE id = $2"
    );
    assert.equal(
        compilePostgresSql(
            "CREATE TABLE alunos (id INTEGER PRIMARY KEY AUTOINCREMENT, aluno_id INTEGER, created_at DATETIME)"
        ),
        "CREATE TABLE alunos (id BIGSERIAL PRIMARY KEY, aluno_id BIGINT, created_at TIMESTAMP)"
    );
    assert.equal(
        compilePostgresSql(
            "INSERT INTO tokens_redefinicao_senha (aluno_id, expires_at) VALUES (?, datetime('now', '+30 minutes'))",
            { returnInsertedId: true }
        ),
        "INSERT INTO tokens_redefinicao_senha (aluno_id, expires_at) VALUES ($1, CURRENT_TIMESTAMP + INTERVAL '30 minutes') RETURNING id"
    );
});

test("transações usam a mesma conexão e preservam lastID", async () => {
    const pool = new FakePool();
    const database = new PostgresDatabase(pool);

    await database.transaction(async () => {
        const inserted = await database.runAsync(
            "INSERT INTO alunos (nome, email, senha) VALUES (?, ?, ?)",
            ["Teste", "teste@example.test", "hash"]
        );
        assert.equal(inserted.lastID, 42);
        assert.equal(inserted.changes, 1);

        const student = await database.getAsync(
            "SELECT id FROM alunos WHERE id = ?",
            [inserted.lastID]
        );
        assert.equal(student.id, 42);
    });

    assert.deepEqual(
        pool.statements.map(statement => statement.connection),
        ["client", "client", "client", "client"]
    );
    assert.deepEqual(
        pool.statements.map(statement => statement.sql.split(" ")[0]),
        ["BEGIN", "INSERT", "SELECT", "COMMIT"]
    );
    assert.equal(pool.releases, 1);
});

test("falha na transação executa rollback e libera a conexão", async () => {
    const pool = new FakePool();
    const database = new PostgresDatabase(pool);

    await assert.rejects(
        database.transaction(async () => {
            await database.runAsync(
                "INSERT INTO alunos (nome, email, senha) VALUES (?, ?, ?)",
                ["Teste", "teste@example.test", "hash"]
            );
            throw new Error("falha simulada");
        }),
        /falha simulada/
    );

    assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
    assert.equal(pool.releases, 1);
});
