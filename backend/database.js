
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL não foi configurada.");
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === "production"
        ? { rejectUnauthorized: false }
        : false,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});

pool.on("error", (erro) => {
    console.error("Erro inesperado no PostgreSQL:", erro.message);
});

async function testarConexao() {
    const resultado = await pool.query("SELECT NOW() AS horario");
    console.log("PostgreSQL conectado!", resultado.rows[0].horario);
}

module.exports = {
    pool,
    testarConexao
};
