const axios = require("axios");

const AI_URL = "https://api.cohere.ai/v1/chat";
const AI_MODEL = "command-r-plus-08-2024";
const AI_TIMEOUT_MS = 30000;
const MAX_MESSAGE_LENGTH = 8000;

// What the user is told. The provider's own reply is never passed on.
function describeFailure(error) {
    if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
        return [504, "The AI assistant took too long to answer. Try again."];
    }
    if (error.response?.status === 429) {
        return [503, "The AI assistant is busy. Try again in a minute."];
    }
    return [502, "The AI assistant is unavailable right now."];
}

const chatWithAI = async (req, res) => {
    const message = req.body?.message;

    if (typeof message !== "string" || !message.trim()) {
        return res.status(400).json({ message: "Message is required" });
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
        return res.status(413).json({ message: `Messages can have up to ${MAX_MESSAGE_LENGTH} characters` });
    }
    if (!process.env.COHERE_API_KEY) {
        return res.status(503).json({ message: "The AI assistant is not configured on this server." });
    }

    try {
        const response = await axios.post(
            AI_URL,
            { model: AI_MODEL, message, temperature: 0.6 },
            {
                timeout: AI_TIMEOUT_MS,
                headers: { Authorization: `Bearer ${process.env.COHERE_API_KEY}` },
            }
        );

        const reply = response.data?.text;
        if (typeof reply !== "string" || !reply.trim()) {
            throw new Error("the provider returned no text");
        }
        return res.status(200).json({ reply: reply.trim() });
    } catch (error) {
        const [status, text] = describeFailure(error);
        // Only the status or code: an axios error object also holds the API key.
        console.error("AI chat failed:", error.response?.status || error.code || error.message);
        return res.status(status).json({ message: text });
    }
};

module.exports = { chatWithAI };
