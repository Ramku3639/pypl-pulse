// Vercel serverless entry point. All /api/* and /badge/* requests are rewritten here (see vercel.json).
module.exports = require('../server.js').handle;
