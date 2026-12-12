const { rateLimit } = require("express-rate-limit");

const common = { standardHeaders: "draft-7", legacyHeaders: false };

// Counts failures only, so normal sign-ins never use up the limit.
const authLimiter = rateLimit({
    ...common,
    windowMs: 15 * 60 * 1000,
    limit: 20,
    skipSuccessfulRequests: true,
    message: { message: "Too many attempts. Try again in a few minutes." },
});

// Runs after auth, so the limit is per account.
const aiLimiter = rateLimit({
    ...common,
    windowMs: 60 * 1000,
    limit: 20,
    keyGenerator: (req) => String(req.user._id),
    message: { message: "Too many questions. Wait a minute and try again." },
});

module.exports = { authLimiter, aiLimiter };
