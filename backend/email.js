
const BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";

function createBrevoMailer({
    apiKey = process.env.BREVO_API_KEY,
    senderEmail = process.env.BREVO_SENDER_EMAIL,
    senderName = process.env.BREVO_SENDER_NAME || "Meu Futuro",
    fetchImpl = globalThis.fetch
} = {}) {
    const configured = Boolean(
        apiKey &&
        senderEmail &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail) &&
        typeof fetchImpl === "function"
    );

    async function send({ to, subject, text, html }) {
        if (!configured) {
            throw new Error("Serviço de e-mail não configurado.");
        }

        const response = await fetchImpl(BREVO_API_URL, {
            method: "POST",
            headers: {
                "accept": "application/json",
                "api-key": apiKey,
                "content-type": "application/json"
            },
            body: JSON.stringify({
                sender: {
                    name: senderName,
                    email: senderEmail
                },
                to: [{ email: to }],
                subject,
                textContent: text,
                htmlContent: html
            })
        });

        if (!response.ok) {
            throw new Error(
                `Falha no envio pela Brevo. HTTP ${response.status}.`
            );
        }

        return true;
    }

    return {
        configured,
        send
    };
}

module.exports = { createBrevoMailer };
