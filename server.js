require("dotenv").config({ path: [".env.local", ".env"] });

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const rateLimit = require("express-rate-limit");

const connectDB = require("./config/db");
const errorHandler = require("./middleware/errorHandler");

const app = express();

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must contain at least 32 characters");
}

app.use(helmet({contentSecurityPolicy:{directives:{frameSrc:["'self'","blob:"]}}}));

app.use(
  cors({
    origin: (process.env.FRONTEND_URL || "http://localhost:5173").split(",").map(url => url.trim()),
    credentials: false,
  })
);

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan("dev"));

app.use(
  ["/api/auth/request-otp", "/api/auth/resend-otp"],
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    message: { message: "Too many requests. Please try again later." },
    standardHeaders: "draft-8",
    legacyHeaders: false,
  })
);
 

app.use("/api/auth/login", rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true,
  message: { message: "Too many attempts. Try again later." },
}));
app.use("/api/auth/verify-otp", rateLimit({
  windowMs: 15 * 60 * 1000, limit: 50, skipSuccessfulRequests: true,
  message: { message: "Too many attempts. Try again later." },
}));

app.get("/api/health", (req, res) => {
  const ready = require("mongoose").connection.readyState === 1;
  res.status(ready ? 200 : 503).json({ ready });
});
app.use("/api", require("./middleware/validateRequest"));
app.use("/api", require("./middleware/audit"));
app.use("/api/auditlogs", require("./routes/auditlogs"));
app.use("/api/auth", require("./routes/auth"));
app.use("/api/organizations", require("./routes/organizations"));
app.use("/api/users", require("./routes/users"));
app.use("/api/employees", require("./routes/employees"));
app.use("/api/documents", require("./routes/documents"));
app.use("/api/tasks", require("./routes/tasks"));
app.use("/api/certificates", require("./routes/certificates"));
app.use("/api/dashboard", require("./routes/dashboard"));

if (process.env.FRONTEND_DIST) {
  const path = require("node:path");
  const dist = path.resolve(process.env.FRONTEND_DIST);
  app.use(express.static(dist));
  app.get(/^(?!\/api(?:\/|$)).*/i, (req, res) => res.sendFile(path.join(dist, "index.html")));
}

app.get("/", (req, res) => {
  res.send("Server Running");
});

app.use((req, res) => {
  res.status(404).json({
    message: "API route not found",
  });
});

app.use(errorHandler);

const PORT = process.env.PORT || 5000;

async function startServer() {
  await connectDB();

  require("./jobs/expiryJob").startExpiryJob();
  return app.listen(PORT, process.env.HOST || "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}
 
if (require.main === module) startServer();
module.exports = app;
module.exports.startServer = startServer;
