const express = require("express");
const { chatWithAI } = require("../controllers/ai.controller");
const { auth } = require("../middleware/auth");
const { aiLimiter } = require("../middleware/rateLimit");
const router = express.Router();

router.post("/chat", auth, aiLimiter, chatWithAI);

module.exports = router;
